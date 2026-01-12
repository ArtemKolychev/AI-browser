export interface PageElement {
  selector: string;
  tagName: string;
  text: string;
  type?: string;
  placeholder?: string;
  role?: string;
  ariaLabel?: string;
  name?: string;
  id?: string;
  labelText?: string;
  visible: boolean;
  x: number;
  y: number;
  width: number;
  height: number;
  // Validation error indicators
  ariaInvalid?: boolean;
  hasErrorMessage?: boolean;
  errorMessage?: string;
  hasRedBorder?: boolean;
  validationStatus?: 'invalid' | 'valid' | 'none';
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
