export interface PageElement {
  selector: string;
  tagName: string;
  text: string;
  type?: string;
  placeholder?: string;
  role?: string;
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PageState {
  url: string;
  title: string;
  html?: string;
  text?: string;
  accessibilityTree?: string;
  structuralHash?: string;
  elements?: PageElement[];
  screenshot?: string;
}

export interface BrowserConfig {
  headless: boolean;
  slowMo?: number;
  timeout: number;
}
