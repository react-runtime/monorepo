import { withComponentProviders } from "@react-runtime/core"
import { pipe } from "effect"
import { GreetingService } from "./services/GreetingService.ts"

export const Greeting = pipe(GreetingView, withComponentProviders(GreetingService))

function GreetingView() {
  const greeting = Greeting.useService(GreetingService)
  return <h1>{greeting.message}</h1>
}
