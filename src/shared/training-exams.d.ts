declare module "virtual:kana-training" {
  export const kanaVersion: string;
  const course: import("./kana-training").Course;
  export default course;
}

declare module "virtual:training-course" {
  export const trainingVersion: string;
  const course: import("./training-course").TrainingCourse;
  export default course;
}

declare module "virtual:training-exams" {
  export const trainingVersion: string;
  export const kanaVersion: string;
  const rules: import("./training-rank").ExamRule[];
  export default rules;
}
