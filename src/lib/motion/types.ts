export type Word = {
  word: string;
  start: number;
  end: number;
};

export type Template = "keyword" | "stat" | "hook";

export type Pick = {
  word_start: number;
  word_end: number;
  template: Template;
  confidence: number;
};

export type MotionElement = {
  id: string;
  template: Template;
  text: string;
  start: number;
  end: number;
  position: "top-center" | "top-left";
};
