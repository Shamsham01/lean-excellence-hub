import { expect, test } from "@playwright/test";

const WIDTHS = [390, 768, 1280, 1440] as const;
const THEMES = ["light", "dark"] as const;

for (const theme of THEMES) {
  test(`landing holds one page background and no overflow (${theme})`, async ({
    page,
  }) => {
    await page.addInitScript((value) => {
      window.localStorage.setItem("theme", value);
    }, theme);
    for (const width of WIDTHS) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/");
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));

      const report = await page.evaluate(() => {
        const doc = document.documentElement;
        const sections = [...document.querySelectorAll("main section")].map(
          (section) => getComputedStyle(section).backgroundColor,
        );
        const visible = [...document.querySelectorAll("main picture img")]
          .filter((img) => (img as HTMLElement).offsetParent !== null)
          .map((img) => img.getAttribute("src") ?? "");
        return {
          overflow: doc.scrollWidth - doc.clientWidth,
          sections,
          visible,
          figcaptions: document.querySelectorAll("main figcaption").length,
          text: document.body.innerText,
        };
      });

      expect(report.overflow, `overflow at ${width}`).toBeLessThanOrEqual(1);
      for (const bg of report.sections) {
        expect(bg, `section background at ${width}`).toBe("rgba(0, 0, 0, 0)");
      }
      expect(report.figcaptions).toBe(0);
      expect(report.text).not.toMatch(/harbourfield|£|\$|per month/i);
      expect(report.visible.length).toBeGreaterThan(0);
      const other = theme === "light" ? "dark" : "light";
      for (const src of report.visible) {
        expect(src, `wrong-theme capture at ${width}`).not.toMatch(
          new RegExp(`-${other}\\.webp$`),
        );
      }
    }
  });
}

test("the maturity radar draws the real pillar values", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/#maturity");
  const radar = page.getByRole("img", { name: "Pillar maturity radar" });
  await radar.scrollIntoViewIfNeeded();
  await expect(radar).toBeInViewport();
  await expect(page.locator("[data-radar]")).toHaveClass(/is-drawn/);
  await expect(page.getByLabel("Overall maturity 2.7 out of 5")).toBeVisible();
});

test("the header gains its hairline after scrolling", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const banner = page.getByRole("banner");
  await expect(banner).not.toHaveAttribute("data-scrolled", "true");
  await page.mouse.wheel(0, 400);
  await expect(banner).toHaveAttribute("data-scrolled", "true");
});

test("desktop hero plays once and leaves the Actions board available", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto("/");
  const hero = page.locator("#connect");
  await expect(hero).toHaveAttribute("data-hero-playing", "");
  await expect(hero).not.toHaveAttribute("data-hero-playing", "", {
    timeout: 8000,
  });
  await expect(hero.getByRole("img", { name: /Actions board/ })).toBeVisible();
  // Returning after scrolling must not replay the once-per-load sequence.
  await page.locator("#why").scrollIntoViewIfNeeded();
  await hero.scrollIntoViewIfNeeded();
  await expect(hero).not.toHaveAttribute("data-hero-playing", "");
});

test("finding deck scrubs on desktop and stays in native flow on mobile", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/#why");

  const finding = page.locator("#why");
  const stage = finding.locator(".proposal-finding__stage");
  const cards = finding.locator("[data-finding-card]");
  await expect(finding).toHaveAttribute("data-stack", "pinned");
  await expect(stage).toHaveCSS("position", "sticky");
  await expect(cards).toHaveCount(5);

  for (const [ratio, step] of [
    [0, "Observe"],
    [0.43, "Solve"],
    [0.9, "Learn"],
    [0, "Observe"],
  ] as const) {
    await finding.evaluate((element, progress) => {
      const track = element.querySelector<HTMLElement>(
        ".proposal-finding__track",
      )!;
      const panel = element.querySelector<HTMLElement>(
        ".proposal-finding__stage",
      )!;
      const top = parseFloat(getComputedStyle(panel).top) || 64;
      const range = track.offsetHeight - panel.offsetHeight;
      window.scrollTo(
        0,
        window.scrollY +
          track.getBoundingClientRect().top -
          top +
          progress * range,
      );
    }, ratio);
    await expect(
      finding.locator(".proposal-finding__rail-row[data-state=current]"),
    ).toContainText(step);
  }

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#why");
  await expect(finding).toHaveAttribute("data-stack", "sticky");
  await expect(cards.first()).toHaveCSS("position", "sticky");
  await expect(finding.locator(".proposal-finding__rail")).toBeHidden();
  await expect(cards.last().getByRole("heading")).toHaveText(/05\s+Learn/);
});

test("reduced-motion and no-script views present all five captures without pinning", async ({
  browser,
  page,
  baseURL,
}) => {
  for (const noScript of [false, true]) {
    const context = noScript
      ? await browser.newContext({
          ...(baseURL ? { baseURL } : {}),
          javaScriptEnabled: false,
        })
      : null;
    const view = context ? await context.newPage() : page;
    try {
      await view.setViewportSize({ width: 1440, height: 900 });
      if (!noScript) await view.emulateMedia({ reducedMotion: "reduce" });
      await view.goto("/#why");
      const finding = view.locator("#why");
      const cards = finding.getByRole("list", {
        name: "Five steps from one finding",
      });
      await expect(cards.getByRole("heading")).toHaveText([
        /01\s+Observe/,
        /02\s+Act/,
        /03\s+Solve/,
        /04\s+Improve/,
        /05\s+Learn/,
      ]);
      await expect(cards.getByRole("img")).toHaveCount(5);
      await expect(finding.locator(".proposal-finding__stage")).not.toHaveCSS(
        "position",
        "sticky",
      );
      await expect(view.locator("#connect")).not.toHaveAttribute(
        "data-hero-playing",
        "",
      );
    } finally {
      await context?.close();
    }
  }
});

test("module photos stay inside equally sized cards in both themes", async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "theme",
      new URLSearchParams(location.search).get("theme") ?? "light",
    );
  });
  await page.emulateMedia({ reducedMotion: "reduce" });

  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: 900 });
    const layouts = [];
    for (const theme of THEMES) {
      await page.goto(`/?theme=${theme}#platform`);
      await expect(page.locator("html")).toHaveClass(new RegExp(theme));
      const frames = page.locator(".proposal-module-photo");
      await expect(frames).toHaveCount(4);
      const sizes = await frames.evaluateAll((photos) =>
        photos.map((photo) => {
          const tile = photo.closest("article")!;
          const frame = photo.getBoundingClientRect();
          const card = tile.getBoundingClientRect();
          const image = photo.querySelector("img")!;
          return {
            width: Math.round(frame.width),
            height: Math.round(frame.height),
            left: Math.round(frame.left - card.left),
            right: Math.round(card.right - frame.right),
            cardTop: Math.round(card.top),
            cardHeight: Math.round(card.height),
            imageRatio: Number(image.width) / Number(image.height),
          };
        }),
      );
      for (const [index, size] of sizes.entries()) {
        expect(size.width).toBe(sizes[0]!.width);
        expect(size.cardHeight).toBe(sizes[0]!.cardHeight);
        expect(size.left).toBe(size.right);
        expect(size.left).toBeGreaterThan(15);
        expect(size.width / size.height).toBeCloseTo(1.6, 1);
        expect(size.imageRatio).toBeCloseTo(1.6, 1);
        if (index > 0) {
          const previous = sizes[index - 1]!;
          if (width === 390 || index % 2 === 0) {
            expect(size.cardTop).toBeGreaterThan(previous.cardTop);
          } else {
            expect(size.cardTop).toBe(previous.cardTop);
          }
        }
      }
      layouts.push(
        sizes.map(({ width, height, left, right, cardHeight }) => ({
          width,
          height,
          left,
          right,
          cardHeight,
        })),
      );
    }
    expect(layouts[0]).toEqual(layouts[1]);
  }
});
