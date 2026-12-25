/** The code in a component such as `Card.vue`: its scripts, and what its markup binds. */

/** `<script>`, and what is between the first two `---` of an Astro file. */
const SCRIPT = /(?<=^\s*---\r?\n)[\s\S]*?(?=^---)|(?<=<script\b[^>]*>)[\s\S]*?(?=<\/script>)/gm;
const NO_CODE = /<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/g;
/** `:items`, `@click`, `#item` and `v-if` hold code in their quotes in Vue. */
const BOUND = /^(?:[:@#]|v-)/;
/** `use:tooltip` names a function in Svelte. */
const DIRECTIVE = /^(?:use|transition|in|out|animate):/;
const ATTRIBUTE = /[^\s"'<>/={}]+/y;

const blank = (text: string): string => text.replace(/[^\n]/g, ' ');

/** The text with all but its code left blank, so that everything stays on its line. */
export function componentCode(text: string): string {
  let code = '';
  for (const { index, 0: script } of text.matchAll(SCRIPT))
    if (index >= code.length) code += new Markup(text.slice(code.length, index)).code + script;
  return code + new Markup(text.slice(code.length)).code;
}

class Markup {
  readonly #text: string;
  #at = 0;
  readonly #kept: (readonly [start: number, end: number])[] = [];

  constructor(markup: string) {
    this.#text = markup.replace(NO_CODE, blank);
  }

  get code(): string {
    for (const { index, 0: sign } of this.#text.matchAll(/\{|<(?=[A-Za-z])/g)) {
      if (index < this.#at) continue;
      this.#at = index;
      if (sign === '{') this.#keepBraces();
      else this.#keepTag();
    }
    let code = '';
    for (const [start, end] of this.#kept)
      code += blank(this.#text.slice(code.length, start)) + this.#text.slice(start, end);
    return code + blank(this.#text.slice(code.length));
  }

  /** Keeps what the text has from here to a position, and goes there. */
  #keepTo(end: number): void {
    this.#kept.push([this.#at, end]);
    this.#at = end;
  }

  /** `<Card :items="cart" title="Cart">`, of which `Card` and `cart` are code. */
  #keepTag(): void {
    const name = this.#text.slice(this.#at).search(/[\s/>]/);
    this.#keepTo(name < 0 ? this.#text.length : this.#at + name);
    let attribute = '';
    while (this.#at < this.#text.length && this.#text[this.#at] !== '>') {
      const sign = this.#text[this.#at]!;
      if (sign === '{') this.#keepBraces();
      else if (sign === '"' || sign === "'") this.#keepQuoted(sign, BOUND.test(attribute));
      else attribute = this.#keepAttribute() ?? attribute;
    }
  }

  /** Goes over the name of an attribute, or one other character. */
  #keepAttribute(): string | undefined {
    ATTRIBUTE.lastIndex = this.#at;
    const attribute = ATTRIBUTE.exec(this.#text)?.[0];
    if (attribute === undefined) {
      this.#at += 1;
      return undefined;
    }
    const end = this.#at + attribute.length;
    // `:items` stands for `:items="items"` in Vue.
    const isShort = attribute.startsWith(':') && this.#text[end] !== '=';
    if (isShort || DIRECTIVE.test(attribute)) this.#kept.push([this.#at + attribute.indexOf(':') + 1, end]);
    this.#at = end;
    return attribute;
  }

  /** `:class="size"` is code as a whole, and of `class="card {size}"` what is between the braces. */
  #keepQuoted(quote: string, isCode: boolean): void {
    const closing = this.#text.indexOf(quote, this.#at + 1);
    const end = closing < 0 ? this.#text.length : closing;
    this.#at += 1;
    if (isCode) this.#keepTo(end);
    else
      for (let at = this.#at; at < end; at = this.#at) {
        const braces = this.#text.indexOf('{', at);
        if (braces < 0 || braces >= end) break;
        this.#at = braces;
        this.#keepBraces(end);
      }
    this.#at = end + 1;
  }

  /** Keeps what is between braces, with all pairs of them inside. */
  #keepBraces(most = this.#text.length): void {
    let depth = 0;
    for (let at = this.#at; at < most; at++) {
      if (this.#text[at] === '{') depth += 1;
      else if (this.#text[at] === '}') depth -= 1;
      if (depth === 0) return this.#keepTo(at + 1);
    }
    this.#keepTo(most);
  }
}
