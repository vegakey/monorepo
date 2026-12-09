import { generateIdl } from "./generate-idl";
import { generateClients } from "./generate-clients";
const check = process.argv.includes("--check");
await generateIdl(check);
await generateClients(check);
console.log(
	check ? "IDL and generated clients are current." : "Generated IDL, TypeScript and Rust clients.",
);
