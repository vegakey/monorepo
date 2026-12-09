module
prelude
public import EqualRange
public import CallerBytes
public import Init.ByCases

@[expose] public section
namespace GrantByteEquality.EqualRange

private theorem index_as_some (xs : List UInt8) (j : Nat) (h : j < xs.length) :
    xs[j]? = some ((xs[j]?).getD 0) := by
  rw [List.getElem?_eq_getElem h]
  rfl

/-- In bounded ranges, bytewise equality is exactly equality of the selected slices. -/
theorem bytes_iff_sublist (a b : List UInt8) (sa sb n : Nat)
    (ha : rangeFits a sa n) (hb : rangeFits b sb n) :
    ((∀ j, j < n → (a[sa+j]?).getD 0 = (b[sb+j]?).getD 0) ↔
      (a.drop sa).take n = (b.drop sb).take n) := by
  have hla : ((a.drop sa).take n).length = n :=
    CallerBytes.take_length _ n (by rw [CallerBytes.drop_length]; exact ha.2)
  have hlb : ((b.drop sb).take n).length = n :=
    CallerBytes.take_length _ n (by rw [CallerBytes.drop_length]; exact hb.2)
  constructor
  · intro h
    apply List.ext_getElem?
    intro j
    by_cases hj : j < n
    · rw [CallerBytes.take_index _ n j hj, CallerBytes.take_index _ n j hj,
        CallerBytes.drop_index, CallerBytes.drop_index]
      rw [index_as_some a (sa+j) (by have := ha.1; have := ha.2; omega),
        index_as_some b (sb+j) (by have := hb.1; have := hb.2; omega), h j hj]
    · have hna : ((a.drop sa).take n)[j]? = none :=
        List.getElem?_eq_none_iff.mpr (by rw [hla]; omega)
      have hnb : ((b.drop sb).take n)[j]? = none :=
        List.getElem?_eq_none_iff.mpr (by rw [hlb]; omega)
      rw [hna, hnb]
  · intro h j hj
    have he := congrArg (fun xs : List UInt8 => xs[j]?) h
    rw [CallerBytes.take_index _ n j hj, CallerBytes.take_index _ n j hj,
      CallerBytes.drop_index, CallerBytes.drop_index] at he
    exact congrArg (fun x : Option UInt8 => x.getD 0) he

end GrantByteEquality.EqualRange
