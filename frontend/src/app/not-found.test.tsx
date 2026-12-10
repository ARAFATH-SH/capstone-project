import { render, screen } from "@testing-library/react";

import ErrorPage from "./error";
import NotFound from "./not-found";

describe("error pages", () => {
  it("the 404 page has the colour stacked logo linking to the start page", () => {
    render(<NotFound />);
    const logo = screen.getByRole("img", { name: "ScholarTie" });
    expect(logo.getAttribute("data-logo")).toBe("stacked");
    expect(screen.getByRole("link", { name: "ScholarTie" }).getAttribute("href")).toBe("/");
    expect(screen.getByRole("heading", { name: "Page not found" })).toBeTruthy();
  });

  it("the error page has the same logo and a way to try again", () => {
    const reset = jest.fn();
    render(<ErrorPage error={new Error("boom")} reset={reset} />);
    expect(screen.getByRole("img", { name: "ScholarTie" }).getAttribute("data-logo")).toBe("stacked");
    expect(screen.getByRole("heading", { name: "Something went wrong" })).toBeTruthy();
    expect(screen.queryByText("boom")).toBeNull();
    screen.getByRole("button", { name: "Try again" }).click();
    expect(reset).toHaveBeenCalled();
  });
});
