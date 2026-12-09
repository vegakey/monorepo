import { createRoot } from "react-dom/client";
import { WalletApp } from "../../shared/WalletApp";
import "../../shared/styles.css";
const root = createRoot(document.getElementById("root")!);
root.render(<WalletApp />);
window.addEventListener("pagehide", () => root.unmount(), { once: true });
