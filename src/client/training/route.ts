import { asyncPage } from "../lib/async-page";

// Keep the guide's progress and voice controls in the existing lazy training bundle.
const load = () => import("./TrainingPage");
export const trainingPage = asyncPage("基礎練習", load);
export const GuideCheers = asyncPage("応援の設定", async () => ({ default: (await load()).GuideCheers })).Page;
