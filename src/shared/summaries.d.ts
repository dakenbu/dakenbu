declare module "virtual:passage-summaries" {
  const summaries: ReturnType<typeof import("../client/practice/manuscript").passageSummary>[];
  export default summaries;
}
