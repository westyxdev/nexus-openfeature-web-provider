export { NexusProvider, createOpenFeatureProvider } from './provider';
export type { NexusWebProviderConfig } from './provider';
export type { NexusProviderOptions } from './bridge/options';
// The types the configuration, the provider's getters and the observer hooks refer to.
export type {
  NexusConnectionState,
  NexusHaltReason,
  NexusLogFields,
  NexusLogger,
  NexusStreamObserver,
  NexusStreamState,
  NexusSyncError,
} from './core/index';

// The errors that can reach a caller, exported so one can be caught by type
// rather than by matching a message. `instanceof` answers from a brand rather
// than from the prototype chain, so it holds for an error raised by any copy of
// these classes - this package ships an ES module and a CommonJS build, and the
// framework SDKs carry copies of their own.
export {
  NexusApiError,
  NexusBillingError,
  NexusClosedError,
  NexusConfigError,
  NexusDevSessionError,
  NexusEnvironmentDisabledError,
  NexusError,
  NexusInitError,
  NexusNotFoundError,
  NexusQuarantinedError,
  NexusResponseTooLargeError,
  NexusServerError,
  NexusServiceLockedError,
  NexusTimeoutError,
  NexusUnauthorizedError,
} from './core/errors';
