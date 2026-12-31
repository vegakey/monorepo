import { Agentation } from "agentation";

/** Local annotation tooling is excluded from production by main.tsx's DEV guard. */
export default function LocalAgentation() {
	return <Agentation />;
}
