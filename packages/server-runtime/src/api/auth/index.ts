export {
	createVegakeyEmailOtpDelivery,
	createResendEmailOtpSender,
	DevelopmentEmailOutbox,
	type VegakeyEmailOtpMessage,
	type VegakeyEmailOtpSender,
} from "./email";
export {
	type AdminOAuthClientRegistrationBody,
	type AuthPoolConfig,
	type VegakeyAuth,
	type VegakeyAuthSession,
	createAuthPool,
	createVegakeyAuth,
	ensureVegakeyAuthSupportSchema,
} from "./auth";
export {
	type PublicBrowserClientConfig,
	preRegisterBrowserOAuthClient,
	type RegisteredVegakeyOAuthClient,
} from "./clients";
export {
	VEGAKEY_IDENTITY_SCOPES,
	VEGAKEY_OAUTH_SCOPES,
	DEMO_AUTH_OTP,
	type VegakeyAuthConfig,
	type VegakeyIdentityScope,
	type VegakeyOAuthScope,
	normalizeResourceIdentifier,
	type ResolvedVegakeyAuthConfig,
	resolveVegakeyAuthConfig,
} from "./config";
export {
	type ConsentPageOptions,
	escapeHtml,
	renderConsentPage,
	renderSignInPage,
	type SignInPageOptions,
} from "./html";
export {
	bearerTokenFromHeaders,
	createProtectedResourceMetadata,
	createResourceTokenVerifier,
	createTrackedJwtAssertion,
	type ProtectedResourceMetadataConfig,
	protectedResourceMetadataResponse,
	type ResourceTokenVerifier,
	type ResourceTokenVerifierConfig,
	type VerifiedResourceToken,
} from "./resource";
