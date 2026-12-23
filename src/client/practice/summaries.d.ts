declare module "virtual:passage-summaries" {
  const summaries: ReturnType<typeof import("./manuscript").passageSummary>[];
  export default summaries;
}
