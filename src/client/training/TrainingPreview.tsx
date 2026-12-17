import { HomeFingers } from "./Hands";
import { KeyboardDiagram } from "./KeyboardDiagram";
import "./training.css";

export function TrainingPreview() {
  return (
    <div className="drill-preview mx-auto max-w-80" aria-hidden="true">
      <KeyboardDiagram active="fj" layout="jis">
        <HomeFingers />
      </KeyboardDiagram>
    </div>
  );
}
