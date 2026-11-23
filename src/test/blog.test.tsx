import fs from "node:fs";
import path from "node:path";
import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes } from "react-router-dom";
import { describe, expect, it } from "vitest";
import { BLOG_POSTS, blogWordCount, findBlogPost } from "../content/blog";
import { BlogIndexPage, BlogPostPage } from "../pages/BlogPage";
import { ResourcesPage } from "../pages/ResourcesPage";

describe("public GrantDeskHQ blog", () => {
  it("publishes seven substantive, source-linked articles", () => {
    expect(BLOG_POSTS).toHaveLength(7);
    for (const post of BLOG_POSTS) {
      expect(blogWordCount(post)).toBeGreaterThan(250);
      expect(post.description.length).toBeGreaterThan(60);
      expect(post.sources.every((source) => source.url.startsWith("https://"))).toBe(true);
    }
    const retainedLongFormPages = BLOG_POSTS.filter((post) => ["turn-grant-agreement-into-reporting-plan", "grant-closeout-checklist", "post-award-grant-management-software"].includes(post.slug));
    expect(retainedLongFormPages).toHaveLength(3);
    expect(retainedLongFormPages.every((post) => blogWordCount(post) > 400)).toBe(true);
    const staticRoutes = fs.readFileSync(path.resolve("scripts/create-spa-routes.js"), "utf8");
    expect(staticRoutes).toContain("BLOG_POSTS.map(articlePage)");
    expect(staticRoutes).toContain("route: `blog/${post.slug}`");
  });

  it("renders a discoverable article with source links and a self-service CTA", () => {
    render(<MemoryRouter initialEntries={["/blog/post-award-grant-reporting-checklist"]}><Routes><Route path="/blog/:slug" element={<BlogPostPage />} /><Route path="/pricing" element={<div>Pricing</div>} /></Routes></MemoryRouter>);
    expect(screen.getByRole("heading", { name: /which budget goes in a grant report/i })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /start your free first award/i })).toHaveAttribute("href", "/assessment");
    expect(screen.getByRole("link", { name: /view self-service plans/i })).toHaveAttribute("href", "/pricing");
    expect(screen.getByRole("link", { name: /schumann fund for new jersey report/i })).toHaveAttribute("href", expect.stringMatching(/^https:\/\//));
    expect(screen.getByRole("link", { name: "All resources" })).toHaveAttribute("href", "/resources");
  });

  it("sets canonical, OpenGraph, and Article metadata per article", () => {
    render(<MemoryRouter initialEntries={["/blog/budget-to-actual-grant-reporting-workflow"]}><Routes><Route path="/blog/:slug" element={<BlogPostPage />} /></Routes></MemoryRouter>);
    const property = (name: string) => Array.from(document.querySelectorAll<HTMLMetaElement>("meta[property]")).find((element) => element.getAttribute("property") === name)?.getAttribute("content");
    expect(document.title).toMatch(/grant budget vs actual: worked example/i);
    expect(property("og:type")).toBe("article");
    expect(property("og:url")).toBe("https://grantdeskhq.com/blog/budget-to-actual-grant-reporting-workflow");
    expect(property("article:published_time")).toBe("2026-08-16");
    expect(property("article:modified_time")).toBe("2026-10-07");
    expect(document.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe("https://grantdeskhq.com/blog/budget-to-actual-grant-reporting-workflow");
  });

  it("renders synthetic worked-example tables and public downloads without altering the assessment CTA", () => {
    render(<MemoryRouter initialEntries={["/blog/budget-to-actual-grant-reporting-workflow"]}><Routes><Route path="/blog/:slug" element={<BlogPostPage />} /></Routes></MemoryRouter>);
    expect(screen.getByRole("heading", { name: /why does the report still need approval/i })).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveTextContent("$55,200");
    expect(screen.getByRole("link", { name: /synthetic Excel workbook/i })).toHaveAttribute("href", "/resources/downloads/grant-report-example/GrantDeskHQ-budget-vs-actual.xlsx");
    expect(screen.getByRole("link", { name: /complete synthetic source packet/i })).toHaveAttribute("href", "/resources/downloads/grant-report-example/GrantDeskHQ-synthetic-report-kit.zip");
    expect(screen.getByRole("link", { name: /start your free first award/i })).toHaveAttribute("href", "/assessment");
  });

  it("publishes the 30-day closeout ledger reconciliation and reusable worksheet", () => {
    render(<MemoryRouter initialEntries={["/blog/grant-closeout-checklist"]}><Routes><Route path="/blog/:slug" element={<BlogPostPage />} /></Routes></MemoryRouter>);
    expect(screen.getByRole("heading", { name: /30-day grant project closeout/i })).toBeInTheDocument();
    expect(screen.getByRole("table")).toHaveTextContent("$33,000");
    expect(screen.getByRole("link", { name: /reusable closeout worksheet/i })).toHaveAttribute("href", "/resources/downloads/grant-closeout-worksheet.csv");
    expect(screen.getByRole("link", { name: /start your free first award/i })).toHaveAttribute("href", "/assessment");
  });

  it("uses real public-resource paths in the quarterly-report article", () => {
    render(<MemoryRouter initialEntries={["/blog/grant-progress-report-workflow"]}><Routes><Route path="/blog/:slug" element={<BlogPostPage />} /></Routes></MemoryRouter>);
    expect(screen.getByRole("link", { name: /filled synthetic report packet/i })).toHaveAttribute("href", "/resources/downloads/grant-report-example/GrantDeskHQ-synthetic-report-kit.zip");
    expect(screen.getByRole("link", { name: /copyable program-update handoff template/i })).toHaveAttribute("href", "/resources/downloads/grant-report-example/program-update-handoff-template.md");
  });

  it.each([
    ["turn-grant-agreement-into-reporting-plan", /turn a grant agreement into a practical reporting plan/i],
    ["grant-progress-report-workflow", /completed quarterly grant report/i],
    ["grant-closeout-checklist", /30-day grant project closeout/i],
    ["post-award-grant-management-software", /post-award grant management software/i]
  ])("publishes the candidate route %s with unique metadata and internal links", (slug, heading) => {
    render(<MemoryRouter initialEntries={["/blog/" + slug]}><Routes><Route path="/blog/:slug" element={<BlogPostPage />} /></Routes></MemoryRouter>);
    expect(screen.getByRole("heading", { name: heading })).toBeInTheDocument();
    expect(document.querySelector('meta[name="description"]')?.getAttribute("content")).toBe(findBlogPost(slug)?.description);
    expect(document.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe("https://grantdeskhq.com/blog/" + slug);
    expect(screen.getByRole("link", { name: "All resources" })).toHaveAttribute("href", "/resources");
    expect(screen.getByRole("link", { name: /start your free first award/i })).toHaveAttribute("href", "/assessment");
  });

  it("renders only published resources on the public Resources hub", () => {
    render(<MemoryRouter><ResourcesPage /></MemoryRouter>);
    expect(screen.getByRole("heading", { name: "Practical resources for post-award grant reporting" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Guides & articles" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Templates & checklists" })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /why does the report still need approval/i })).toHaveAttribute("href", "/blog/budget-to-actual-grant-reporting-workflow");
    expect(screen.getByRole("link", { name: /which budget goes in a grant report/i })).toHaveAttribute("href", "/blog/post-award-grant-reporting-checklist");
    expect(screen.getByRole("link", { name: "Try GrantDeskHQ with one award" })).toHaveAttribute("href", "/assessment");
    expect(document.title).toBe("Post-Award Grant Reporting Resources | GrantDeskHQ");
    expect(document.querySelector("link[rel=canonical]")?.getAttribute("href")).toBe("https://grantdeskhq.com/resources");
  });

  it("renders both articles on the public index", () => {
    render(<MemoryRouter><BlogIndexPage /></MemoryRouter>);
    expect(screen.getAllByRole("link", { name: /read article/i })).toHaveLength(7);
  });
});
