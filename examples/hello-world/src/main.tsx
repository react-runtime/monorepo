import { ROOT_LAYER, ServiceRoot } from "@react-runtime/core"
import { Layer, ManagedRuntime } from "effect"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import { Greeting } from "./modules/Greeting/Greeting.tsx"
import { Greeter } from "./services/greeting/Greeter.ts"

const runtime = ManagedRuntime.make(ROOT_LAYER.pipe(Layer.provideMerge(Greeter.layer)))

const element = document.getElementById("root")
if (element === null) throw new Error("no #root element")

createRoot(element).render(
  <StrictMode>
    <ServiceRoot runtime={runtime}>
      <Greeting />
    </ServiceRoot>
  </StrictMode>,
)
