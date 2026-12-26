declare module "virtual:training-cheers" {
  const lines: import("../../shared/training-cheers").Cheer[];
  export default lines;
}

declare module "virtual:cheer-clips" {
  const urls: Record<string, string>;
  export default urls;
}
