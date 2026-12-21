declare module "virtual:practice-index" {
  type Entry = { id: string; title: string };
  const catalog: { lesson: Entry[]; exam: Entry[]; passage: Entry[] };
  export default catalog;
}
