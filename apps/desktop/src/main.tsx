import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";
import { useAppStore } from "./store/useAppStore";
import "./index.css";

// Dev-only test hook used by the CDP verification scripts. Stripped in production.
if (import.meta.env.DEV) {
  (window as unknown as { __margins?: unknown }).__margins = { store: useAppStore };
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
