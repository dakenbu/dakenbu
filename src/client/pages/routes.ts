import { asyncPage } from "../lib/async-page";

export const roomAdminPage = asyncPage("ルーム設定", () => import("./RoomAdminPage"));
