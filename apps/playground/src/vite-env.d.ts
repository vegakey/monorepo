/// <reference types="vite/client" />

interface ImportMetaEnv {
	readonly VITE_VEGAKEY_NETWORK: import("../network-environment").PlaygroundNetwork;
	readonly VITE_VEGAKEY_API_ORIGIN?: string;
	readonly VITE_VEGAKEY_LOCALNET?: boolean;
}

interface ImportMeta {
	readonly env: ImportMetaEnv;
}
