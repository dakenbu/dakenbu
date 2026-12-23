import { asyncPage } from "../lib/async-page";

export const trainingPage = asyncPage("基礎練習", () => import("./TrainingPage"));
