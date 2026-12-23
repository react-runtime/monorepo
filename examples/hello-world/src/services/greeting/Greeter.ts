import { Service } from "@react-runtime/core"
import { Effect } from "effect"

/** A root service: made once for the app, by the root runtime (main.tsx). */
export class Greeter extends Service<Greeter>()(
  "greeting/Greeter",
  Effect.sync(() => ({ greet: (name: string) => `Hello, ${name}!` })),
) {}
