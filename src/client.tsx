import "./styles.css";
import { createRoot } from "react-dom/client";
import Shell from "./ui/shell";

const root = createRoot(document.getElementById("root")!);
root.render(<Shell />);
