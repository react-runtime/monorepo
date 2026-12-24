import { defineConfig } from "vitepress"

const repo = "https://github.com/react-runtime/react-runtime"

export default defineConfig({
  title: "react-runtime",
  description: "Dependency injection for React on Effect",
  // Served from GitHub Pages at react-runtime.github.io/react-runtime.
  base: "/react-runtime/",
  cleanUrls: true,
  lastUpdated: true,
  themeConfig: {
    nav: [
      { text: "Guide", link: "/services" },
      { text: "Lint rules", link: "/rules" },
      { text: "npm", link: "https://www.npmjs.com/package/@react-runtime/core" },
    ],
    sidebar: [
      {
        text: "Guide",
        items: [
          { text: "Introduction", link: "/" },
          { text: "Defining a service", link: "/services" },
          { text: "Composing and reading", link: "/composing" },
          { text: "The root", link: "/root" },
          { text: "With effect-atom", link: "/effect-atom" },
          { text: "Testing", link: "/testing" },
        ],
      },
      {
        text: "Reference",
        items: [
          { text: "Lint rules", link: "/rules" },
          { text: "Tooling", link: "/tooling" },
        ],
      },
    ],
    outline: [2, 3],
    search: { provider: "local" },
    socialLinks: [{ icon: "github", link: repo }],
    editLink: {
      pattern: `${repo}/edit/master/packages/react-runtime-core/docs/:path`,
      text: "Edit this page on GitHub",
    },
    footer: { message: "Released under the MIT licence." },
  },
})
