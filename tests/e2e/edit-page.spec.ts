import { test, expect } from "@playwright/test";

const TEST_EMAIL = process.env.TEST_CREATOR_EMAIL;
const TEST_PASSWORD = process.env.TEST_CREATOR_PASSWORD;

test.describe("/recordings/[id]/edit", () => {
  test.skip(
    !TEST_EMAIL || !TEST_PASSWORD,
    "requires TEST_CREATOR_EMAIL + TEST_CREATOR_PASSWORD env vars"
  );

  test("anon redirects to login", async ({ page }) => {
    await page.goto(
      "/recordings/00000000-0000-0000-0000-000000000000/edit"
    );
    await expect(page).toHaveURL(/\/login/);
  });

  test("owner sees the edit shell on a real recording", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(TEST_EMAIL!);
    await page.getByLabel("Password").fill(TEST_PASSWORD!);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    const cardWithId = page.locator("[data-recording-id]").first();
    await expect(cardWithId).toBeVisible();
    const id = await cardWithId.getAttribute("data-recording-id");
    expect(id).toBeTruthy();

    await page.goto(`/recordings/${id}/edit`);
    await expect(
      page.getByRole("link", { name: /Dashboard/i })
    ).toBeVisible();
    // Edit page header shows the share URL with a "Open original →" link
    // and a Rename pencil button. Status renders as a Badge (no "Status:" prefix).
    await expect(
      page.getByRole("link", { name: /Open original/i })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: /Rename/i })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Clips" })
    ).toBeVisible();
    const activity = page.getByRole("link", { name: "Viewer activity" });
    if (await activity.isVisible()) {
      await activity.click();
      await expect(page.getByRole("link", { name: "Open original" })).toBeHidden();
      await expect(page.getByRole("heading", { name: "Playback and clicks" })).toBeVisible();
      await page.getByRole("link", { name: "Edit", exact: true }).click();
      await expect(page.getByRole("link", { name: "Open original" })).toBeVisible();
    }
    await page.getByRole("button", { name: "Add clip" }).click();
    await expect(
      page.getByRole("dialog", { name: "Add a clip" })
    ).toBeVisible();
    await expect(
      page.getByPlaceholder("Paste a Loomola URL or search your videos")
    ).toBeVisible();
  });

  test("non-owner gets 404", async ({ page }) => {
    await page.goto("/login");
    await page.getByLabel("Email").fill(TEST_EMAIL!);
    await page.getByLabel("Password").fill(TEST_PASSWORD!);
    await page.getByRole("button", { name: "Sign in" }).click();
    await expect(page).toHaveURL("/");

    const res = await page.goto(
      "/recordings/11111111-2222-3333-4444-555555555555/edit"
    );
    expect(res?.status()).toBe(404);
  });
});
