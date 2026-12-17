declare module "virtual:training-course" {
  const course: import("../../shared/training-course").TrainingCourse;
  export default course;
}

declare module "virtual:training-cheers" {
  const lines: import("../../shared/training-cheers").Cheer[];
  export default lines;
}
