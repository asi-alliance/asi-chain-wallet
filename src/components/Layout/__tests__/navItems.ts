import { navItemsFor } from "../navItems";

const paths = (hasAccounts: boolean, bridgeEnabled: boolean): string[] =>
    navItemsFor(hasAccounts, bridgeEnabled).map(({ path }) => path);

test("hides Bridge when it is not configured", () => {
    expect(paths(true, false)).not.toContain("/bridge");
    expect(paths(true, false)).toContain("/send");
});

test("shows Bridge when it is configured", () => {
    expect(paths(true, true)).toContain("/bridge");
});

test("keeps the accountless navigation unchanged", () => {
    expect(paths(false, false)).toEqual(["/accounts"]);
    expect(paths(false, true)).toEqual(["/accounts"]);
});
