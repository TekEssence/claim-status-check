import type { Frame, Page } from "playwright-core";

type PortalScope = Page | Frame;

const inNetworkLabel = /^In[\s-]+Network$/i;
const outOfNetworkLabel = /^Out[\s-]+of[\s-]+Network$/i;
const allNetworksLabel = /^All[\s-]+Networks?$/i;
const memberActionLabel = /^(?:Check Claim Status|Member ID Card|View Member['’]s Language Preference|Patient Attribution)$/i;

async function hasBlueMemberAction(page: PortalScope): Promise<boolean> {
  const actions = page.getByRole("button", { name: memberActionLabel })
    .or(page.getByRole("link", { name: memberActionLabel })).filter({ visible: true });
  return actions.evaluateAll((elements) => elements.some((element) => {
    const color = window.getComputedStyle(element).backgroundColor;
    const rgb = color.match(/^rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!rgb) return false;
    const [, red, green, blue] = rgb.map(Number);
    return blue >= 100 && blue > red + 25 && blue > green + 18;
  }));
}

async function hasInNetworkLimitation(page: PortalScope): Promise<boolean> {
  return page.getByText(/^Limitations?:?$/i).filter({ visible: true }).evaluateAll((headings) =>
    headings.some((heading) => {
      let block = heading.parentElement;
      while (block && block !== document.body) {
        const text = block.innerText.trim();
        if (!/^Limitations?\b/i.test(text)) break;
        if (/^Limitations?:?\s+In[\s-]+Network(?:\s|$)/i.test(text)) return true;
        block = block.parentElement;
      }
      return false;
    }));
}

export async function hasApexInNetworkEvidence(page: PortalScope): Promise<boolean> {
  const label = page.getByText(/^Filter by Network$/i).filter({ visible: true }).first();
  if (!await label.isVisible()) return false;

  let container = label.locator("xpath=..");
  for (let depth = 0; depth < 4; depth += 1) {
    const filters = container.locator("button, [role='button'], [role='option'], [role='radio'], [role='tab']").filter({ visible: true });
    const names = (await filters.allTextContents()).map((name) => name.trim());
    if (!names.some((name) => inNetworkLabel.test(name))) {
      container = container.locator("xpath=..");
      continue;
    }
    if (!names.some((name) => outOfNetworkLabel.test(name))) return true;
    if (names.some((name) => allNetworksLabel.test(name)) && await hasBlueMemberAction(page)) return true;
    return hasInNetworkLimitation(page);
  }
  return false;
}
