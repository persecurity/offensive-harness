import type { Locator as PwLocator, Page } from "playwright";
import type { Locator, SelectorProfile } from "@hydra/contracts";

/** Turn one profile Locator into a live Playwright locator on a page. */
export function toPwLocator(page: Page, loc: Locator): PwLocator {
  switch (loc.by) {
    case "css":
      return page.locator(loc.value);
    case "testid":
      return page.getByTestId(loc.value);
    case "label":
      return page.getByLabel(loc.value);
    case "text":
      return page.getByText(loc.value, { exact: loc.exact });
    case "role":
      return loc.name === undefined
        ? page.getByRole(loc.role as Parameters<Page["getByRole"]>[0])
        : page.getByRole(loc.role as Parameters<Page["getByRole"]>[0], { name: loc.name });
    case "custom":
      return page.locator(loc.value);
  }
}

/**
 * Binds a SelectorProfile to a page. Scenario/agent code asks for element NAMES;
 * the resolver maps a name to a Playwright locator. Unknown names fail loudly.
 */
export class ProfileResolver {
  constructor(
    private readonly profile: SelectorProfile,
    private readonly page: Page,
  ) {}

  has(name: string): boolean {
    return name in this.profile.elements;
  }

  locator(name: string): PwLocator {
    const loc = this.profile.elements[name];
    if (!loc) {
      const known = Object.keys(this.profile.elements).join(", ");
      throw new Error(`Unknown profile element "${name}". Known elements: ${known}`);
    }
    return toPwLocator(this.page, loc);
  }

  elementNames(): string[] {
    return Object.keys(this.profile.elements);
  }
}
