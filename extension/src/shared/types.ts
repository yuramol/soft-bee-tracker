import type { CreateTrackerInput, StartLiveTrackerInput, Tracker, TrackerProject } from './tracker';

export interface AuthState {
  status: 'signed-in' | 'signed-out' | 'misconfigured';
  email: string | null;
  // Full name when both profile name parts exist; otherwise the email. Null when signed out.
  displayName: string | null;
}

export interface GetAuthStateRequest {
  type: 'GET_AUTH_STATE';
  // when true, verify the access token (getClaims / getUser) instead of trusting local storage
  verify?: boolean;
}

export interface StoreSessionRequest {
  type: 'STORE_SESSION';
  tokenHash: string;
}

export interface ClearSessionRequest {
  type: 'CLEAR_SESSION';
}

export interface OpenLoginRequest {
  type: 'OPEN_LOGIN';
}

export interface GetActiveTrackerRequest {
  type: 'GET_ACTIVE_TRACKER';
}

export interface GetProjectsRequest {
  type: 'GET_PROJECTS';
}

export interface StartLiveTrackerRequest {
  type: 'START_LIVE_TRACKER';
  input: StartLiveTrackerInput;
}

export interface PauseLiveTrackerRequest {
  type: 'PAUSE_LIVE_TRACKER';
  trackerId: string;
}

export interface ResumeLiveTrackerRequest {
  type: 'RESUME_LIVE_TRACKER';
  trackerId: string;
}

export interface FinishLiveTrackerRequest {
  type: 'FINISH_LIVE_TRACKER';
  trackerId: string;
  entry: CreateTrackerInput;
}

export interface DiscardLiveTrackerRequest {
  type: 'DISCARD_LIVE_TRACKER';
  trackerId: string;
}

export interface GetButtonStateRequest {
  type: 'GET_BUTTON_STATE';
  // same meaning as in GetAuthStateRequest
  verify?: boolean;
}

export type ExtensionRequest =
  | GetButtonStateRequest
  | GetAuthStateRequest
  | StoreSessionRequest
  | ClearSessionRequest
  | OpenLoginRequest
  | GetActiveTrackerRequest
  | GetProjectsRequest
  | StartLiveTrackerRequest
  | PauseLiveTrackerRequest
  | ResumeLiveTrackerRequest
  | FinishLiveTrackerRequest
  | DiscardLiveTrackerRequest;

// The popup, the panel and content scripts share this channel; isRequestAllowed decides who may send what.
// A sign-in hash is never sent here.
export type InternalExtensionRequest = Exclude<ExtensionRequest, StoreSessionRequest>;

export interface AuthStateChangedMessage {
  type: 'AUTH_STATE_CHANGED';
  state: AuthState;
  // Monotonic. A slower signed-in update must not overwrite a later logout.
  revision: number;
}

export interface TrackerStateChangedMessage {
  type: 'TRACKER_STATE_CHANGED';
  tracker: Tracker | null;
  revision: number;
  // Server time minus this computer's time, for showing how long the timer has run.
  clockOffsetMs: number;
}

/** What a tab may know: enough to draw the button. null means the worker can't tell right now. */
export interface ButtonState {
  isSignedOut: boolean | null;
  isTracking: boolean | null;
}

export interface ButtonStateChangedMessage {
  type: 'BUTTON_STATE_CHANGED';
  state: ButtonState;
}

// Sent to the popup and the panel only. Tabs get ButtonStateChangedMessage.
export type ExtensionBroadcast = AuthStateChangedMessage | TrackerStateChangedMessage;

export interface AuthSuccessResponse {
  ok: true;
  kind: 'auth';
  state: AuthState;
  revision: number;
}

export interface TrackerSuccessResponse {
  ok: true;
  kind: 'tracker';
  tracker: Tracker | null;
  // Monotonic. An older refresh must not overwrite a later start, pause, or stop.
  revision: number;
  // same meaning as in TrackerStateChangedMessage
  clockOffsetMs: number;
}

export interface ProjectsSuccessResponse {
  ok: true;
  kind: 'projects';
  projects: TrackerProject[];
}

export interface ButtonSuccessResponse {
  ok: true;
  kind: 'button';
  state: ButtonState;
}

export interface ExtensionFailure {
  ok: false;
  message: string;
}

export type ExtensionResponse =
  | AuthSuccessResponse
  | TrackerSuccessResponse
  | ProjectsSuccessResponse
  | ButtonSuccessResponse
  | ExtensionFailure;

export interface ExtensionConfig {
  url: string;
  anonKey: string;
  appOrigin: string;
}
