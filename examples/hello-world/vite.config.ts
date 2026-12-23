import { serviceKeys } from "@react-runtime/core/vite"
import react from "@vitejs/plugin-react"
import { defaultClientConditions, defineConfig } from "vite"

export default defineConfig({
  // Each service class's key written from its name and module (serviceKeys).
  plugins: [serviceKeys(), react()],
  // In this workspace, @react-runtime/core resolves to its sources; an app installing it
  // from npm needs no conditions.
  resolve: { conditions: ["react-runtime-source", ...defaultClientConditions] },
})
