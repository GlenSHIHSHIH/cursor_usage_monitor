import { render } from "preact";
import { App } from "./App";
import { getVsCodeApi } from "./vscode";

const root = document.getElementById("root");
if (root) render(<App vscode={getVsCodeApi()} />, root);
