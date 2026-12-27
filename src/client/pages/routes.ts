import { asyncPage } from "../lib/async-page";
import { roomGuideTitle, roomIntroTitle } from "./room-guide";

export const roomAdminPage = asyncPage("ルーム設定", () => import("./RoomAdminPage"));
export const RomajiGuidePage = asyncPage("ローマ字入力ガイド", () => import("./RomajiGuidePage")).Page;
export const RoomGuidePage = asyncPage(roomGuideTitle, () => import("./RoomGuidePage")).Page;
export const RoomIntroPage = asyncPage(roomIntroTitle, () => import("./RoomIntroPage")).Page;
export const TeamsGuidePage = asyncPage("Microsoft Teams 連携ガイド", () => import("./TeamsGuidePage")).Page;
export const GoogleChatGuidePage = asyncPage("Google Chat 連携ガイド", () => import("./GoogleChatGuidePage")).Page;
export const RankingApiPage = asyncPage("番付API", () => import("./RankingApiPage")).Page;
export const AboutPage = asyncPage("打鍵部について", () => import("./AboutPage")).Page;
export const TermsPage = asyncPage("利用規約", () => import("./TermsPage")).Page;
export const PrivacyPage = asyncPage("プライバシーポリシー", () => import("./PrivacyPage")).Page;
