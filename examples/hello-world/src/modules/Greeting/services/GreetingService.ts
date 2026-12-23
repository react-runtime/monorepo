import { Service } from "@react-runtime/core"
import { Effect } from "effect"
import { Greeter } from "../../../services/greeting/Greeter.ts"

/** A component service: made for each Greeting drawn, built over the root's Greeter. */
export class GreetingService extends Service<GreetingService>()(
  "Greeting/GreetingService",
  Effect.gen(function* () {
    const greeter = yield* Greeter
    return { message: greeter.greet("world") }
  }),
) {}
