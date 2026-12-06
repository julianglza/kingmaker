import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Markdown } from "../src/components/markdown";

const html = (text: string) => renderToStaticMarkup(<Markdown text={text} />);

describe("Markdown", () => {
  it("renders a coin link inside bold instead of showing its syntax", () => {
    const out = html("- **[BTC](coin:bitcoin):** Hayes would buy at $42K.");
    expect(out).not.toContain("](coin:");
    expect(out).toContain('href="/coin/bitcoin"');
    expect(out).toMatch(/<strong[^>]*>.*BTC.*:<\/strong>/);
  });

  it("renders call links and web links", () => {
    const out = html("[Mayne short BTC](call:6b2c8689-e215-4f43-ae7a-f6d8ace02c55) and [a Yahoo piece](https://finance.yahoo.com/x).");
    expect(out).toContain('href="/?open=6b2c8689-e215-4f43-ae7a-f6d8ace02c55"');
    expect(out).toContain('href="https://finance.yahoo.com/x"');
    expect(out).toContain('target="_blank"');
    expect(out).not.toContain("](");
  });

  it("keeps plain bold and leaves stray asterisks alone", () => {
    expect(html("**up 6%** today")).toContain("up 6%</strong>");
    expect(html("2 * 3 = 6")).toContain("2 * 3 = 6");
  });
});
