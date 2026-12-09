#if canImport(SwiftUI)
import SwiftUI
#if canImport(UIKit)
import UIKit
#endif

/// Visual code cells share one native input for AutoFill, paste and VoiceOver.
/// Editing never submits the code; the verification screen owns that decision.
@MainActor
struct VegaOTPInput: View {
    @Binding var code: String
    var codeLength = 6
    var isInvalid = false
    var isEnabled = true
    @State private var isFocused = true
    @State private var selection = NSRange(location: 0, length: 0)
    @ScaledMetric(relativeTo: .title2) private var cellHeight: CGFloat = 56
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.isEnabled) private var inheritedEnabled
    @Environment(\.vegaAccountTrayContentCovered) private var covered

    private var length: Int { max(1, codeLength) }
    private var inputEnabled: Bool { isEnabled && inheritedEnabled && !covered }

    static func normalizedCode(_ value: String, length: Int) -> String {
        String(value.unicodeScalars.filter { (48...57).contains($0.value) }.prefix(max(1, length)).map(Character.init))
    }

    var body: some View {
        let digits = Array(Self.normalizedCode(code, length: length))
        ZStack {
            HStack(spacing: 8) {
                ForEach(0..<length, id: \.self) { index in
                    let selected = selection.length > 0 && NSLocationInRange(index, selection)
                    let active = inputEnabled && isFocused && (selected || index == min(selection.location, length - 1))
                    Text(index < digits.count ? String(digits[index]) : " ")
                        .vegakeyFont(.title).monospacedDigit().lineLimit(1).minimumScaleFactor(0.5)
                        .foregroundStyle(VegakeyTheme.text(in: colorScheme))
                        .frame(maxWidth: .infinity).frame(height: min(cellHeight, 80))
                        .background(VegakeyTheme.surface(in: colorScheme), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
                        .overlay {
                            RoundedRectangle(cornerRadius: 16, style: .continuous)
                                .strokeBorder(isInvalid ? Color.red : active ? VegakeyTheme.text(in: colorScheme) : VegakeyTheme.border(in: colorScheme), lineWidth: active || isInvalid ? 2 : 1)
                        }
                }
            }.accessibilityHidden(true)
            #if canImport(UIKit)
            VegaOTPField(code: $code, isFocused: $isFocused, selection: $selection,
                         codeLength: length, isEnabled: inputEnabled, isInvalid: isInvalid)
            #else
            TextField("Verification code", text: $code)
                .textContentType(.oneTimeCode).textFieldStyle(.plain).foregroundStyle(.clear)
                .disabled(!inputEnabled).accessibilityLabel("Verification code")
                .accessibilityHint("Enter or paste the \(length)-digit code, then choose Verify email.")
            #endif
        }
        .frame(height: min(cellHeight, 80)).frame(maxWidth: .infinity)
        .environment(\.layoutDirection, .leftToRight)
        .opacity(isEnabled && inheritedEnabled ? 1 : 0.5)
        .onChange(of: code) { _, value in
            let normalized = Self.normalizedCode(value, length: length)
            if code != normalized { code = normalized }
        }
        .onChange(of: codeLength) { code = Self.normalizedCode(code, length: length) }
    }
}

#if canImport(UIKit)
@MainActor
private struct VegaOTPField: UIViewRepresentable {
    @Binding var code: String
    @Binding var isFocused: Bool
    @Binding var selection: NSRange
    let codeLength: Int
    let isEnabled: Bool
    let isInvalid: Bool

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> VegaOTPTextField {
        let field = VegaOTPTextField()
        field.delegate = context.coordinator
        field.addTarget(context.coordinator, action: #selector(Coordinator.editingChanged(_:)), for: .editingChanged)
        field.keyboardType = .numberPad
        field.textContentType = .oneTimeCode
        field.autocorrectionType = .no
        field.autocapitalizationType = .none
        field.spellCheckingType = .no
        field.smartInsertDeleteType = .no
        field.backgroundColor = .clear
        field.textColor = .clear
        field.tintColor = .clear
        field.borderStyle = .none
        field.font = UIFont.preferredFont(forTextStyle: .title2)
        field.adjustsFontForContentSizeCategory = true
        let toolbar = UIToolbar(frame: CGRect(x: 0, y: 0, width: 0, height: 44))
        toolbar.autoresizingMask = [.flexibleWidth]
        toolbar.tintColor = .label
        toolbar.items = [UIBarButtonItem(systemItem: .flexibleSpace),
                         UIBarButtonItem(title: "Done", style: .done, target: field,
                                         action: #selector(VegaOTPTextField.dismissKeyboard))]
        field.inputAccessoryView = toolbar
        field.semanticContentAttribute = .forceLeftToRight
        field.accessibilityLabel = "Verification code"
        field.accessibilityIdentifier = "vegakey-verification-code"
        field.setContentHuggingPriority(.defaultLow, for: .horizontal)
        field.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        return field
    }

    func updateUIView(_ field: VegaOTPTextField, context: Context) {
        context.coordinator.parent = self
        context.coordinator.isUpdating = true
        defer { context.coordinator.isUpdating = false }
        let normalized = VegaOTPInput.normalizedCode(code, length: codeLength)
        if field.text != normalized {
            field.text = normalized
            field.selectedTextRange = field.textRange(from: field.endOfDocument, to: field.endOfDocument)
            // UIKit delegate callbacks are suppressed during SwiftUI updates.
            // Reconcile the visual selection after a resend or challenge reset.
            let coordinator = context.coordinator
            DispatchQueue.main.async { [weak field, weak coordinator] in
                guard let field, let coordinator, field.text == normalized else { return }
                coordinator.publishSelection(field)
            }
        }
        field.codeLength = codeLength
        field.isEnabled = isEnabled
        field.accessibilityHint = isInvalid
            ? "Code not accepted. Enter or paste a new \(codeLength)-digit code, then choose Verify email."
            : "Enter or paste the \(codeLength)-digit code, then choose Verify email."
        field.requestedFocus = isFocused && isEnabled
        if field.isFirstResponder != field.requestedFocus { field.scheduleFocusUpdate() }
    }

    static func dismantleUIView(_ field: VegaOTPTextField, coordinator: Coordinator) {
        field.requestedFocus = false
        field.delegate = nil
        field.resignFirstResponder()
        field.text = nil
    }

    final class Coordinator: NSObject, UITextFieldDelegate {
        var parent: VegaOTPField
        var isUpdating = false
        init(_ parent: VegaOTPField) { self.parent = parent }

        func textField(_ textField: UITextField, shouldChangeCharactersIn range: NSRange, replacementString string: String) -> Bool {
            guard parent.isEnabled, let replacementRange = Range(range, in: textField.text ?? "") else { return false }
            let existing = textField.text ?? ""
            let replacement = VegaOTPInput.normalizedCode(string, length: parent.codeLength)
            guard string.isEmpty || !replacement.isEmpty else { return false }
            // A complete pasted or AutoFilled code replaces a partially typed code.
            let complete = replacement.count == parent.codeLength
            let value = complete ? replacement : VegaOTPInput.normalizedCode(existing.replacingCharacters(in: replacementRange, with: replacement), length: parent.codeLength)
            textField.text = value
            let offset = complete ? value.count : min(range.location + replacement.count, value.count)
            if let position = textField.position(from: textField.beginningOfDocument, offset: offset) {
                textField.selectedTextRange = textField.textRange(from: position, to: position)
            }
            publish(textField)
            return false
        }

        @objc func editingChanged(_ field: UITextField) {
            let normalized = VegaOTPInput.normalizedCode(field.text ?? "", length: parent.codeLength)
            if field.text != normalized { field.text = normalized }
            publish(field)
        }

        func textFieldDidBeginEditing(_ textField: UITextField) {
            guard !isUpdating else { return }
            if !parent.isFocused { parent.isFocused = true }
            publishSelection(textField)
        }

        func textFieldDidEndEditing(_ textField: UITextField) {
            guard !isUpdating else { return }
            if parent.isFocused { parent.isFocused = false }
        }

        func textFieldDidChangeSelection(_ textField: UITextField) { publishSelection(textField) }

        private func publish(_ field: UITextField) {
            if parent.code != (field.text ?? "") { parent.code = field.text ?? "" }
            publishSelection(field)
        }

        fileprivate func publishSelection(_ field: UITextField) {
            guard !isUpdating, let range = field.selectedTextRange else { return }
            let value = NSRange(location: field.offset(from: field.beginningOfDocument, to: range.start), length: field.offset(from: range.start, to: range.end))
            if parent.selection != value { parent.selection = value }
        }
    }
}

@MainActor
private final class VegaOTPTextField: UITextField {
    var codeLength = 6
    var requestedFocus = false
    private var focusUpdateScheduled = false

    @objc func dismissKeyboard() {
        requestedFocus = false
        resignFirstResponder()
    }

    override func didMoveToWindow() { super.didMoveToWindow(); scheduleFocusUpdate() }

    func scheduleFocusUpdate() {
        guard !focusUpdateScheduled else { return }
        focusUpdateScheduled = true
        DispatchQueue.main.async { [weak self] in
            guard let self else { return }
            self.focusUpdateScheduled = false
            guard self.window != nil else { return }
            if self.requestedFocus && !self.isFirstResponder { self.becomeFirstResponder() }
            else if !self.requestedFocus && self.isFirstResponder { self.resignFirstResponder() }
        }
    }

    private var cellWidth: CGFloat { max(1, (bounds.width - CGFloat(codeLength - 1) * 8) / CGFloat(codeLength)) }

    override func caretRect(for position: UITextPosition) -> CGRect {
        let offset = self.offset(from: beginningOfDocument, to: position)
        let index = min(offset, codeLength - 1)
        let center = CGFloat(index) * (cellWidth + 8) + cellWidth / 2
        let inset = min(cellWidth / 3, 18)
        let x = offset == codeLength ? center + inset : offset < (text ?? "").count ? center - inset : center
        let height = min(28, bounds.height - 16)
        return CGRect(x: x - 1, y: (bounds.height - height) / 2, width: 2, height: height)
    }

    override func closestPosition(to point: CGPoint) -> UITextPosition? {
        let cell = min(codeLength - 1, Int((max(0, point.x) + 4) / (cellWidth + 8)))
        let midpoint = CGFloat(cell) * (cellWidth + 8) + cellWidth / 2
        return position(from: beginningOfDocument, offset: min(cell + (point.x >= midpoint ? 1 : 0), (text ?? "").count))
    }

    override func closestPosition(to point: CGPoint, within range: UITextRange) -> UITextPosition? {
        guard let nearest = closestPosition(to: point) else { return nil }
        let lower = offset(from: beginningOfDocument, to: range.start)
        let upper = offset(from: beginningOfDocument, to: range.end)
        return position(from: beginningOfDocument, offset: min(max(offset(from: beginningOfDocument, to: nearest), lower), upper))
    }

    override func selectionRects(for range: UITextRange) -> [UITextSelectionRect] { [] }

    override func firstRect(for range: UITextRange) -> CGRect {
        let start = caretRect(for: range.start)
        let end = caretRect(for: range.end)
        return CGRect(x: start.minX, y: start.minY, width: max(2, end.maxX - start.minX), height: start.height)
    }
}
#endif
#endif
