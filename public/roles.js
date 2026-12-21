// The one place that says what each key of a room may do.
// server.js enforces it, the control panel draws one row per role from it,
// and test/docmatrix.test.js checks docs/API.md against it. A new role is one line here.
export const ROLES = ['control', 'operator', 'moderator', 'read'];
// Where each role's key is kept in the room record.
export const KEY_FIELD = { control: 'key', operator: 'operatorKey', moderator: 'moderatorKey', read: 'readKey' };
// The screen (`?view=`) each key opens when it does not ask for one. `full` is the raw room state.
export const ROLE_HOME = { control: 'control', operator: 'full', moderator: 'moderator', read: 'full' };
// Every action a room accepts. Kept here so the matrix can be checked role by role.
export const ACTIONS = [
  'start', 'pause', 'reset', 'next', 'prev', 'adjust', 'fixDelay',
  'message', 'hideMessage', 'blackout',
  'addTimer', 'updateTimer', 'deleteTimer', 'move', 'addHeading', 'importTimers', 'undo',
  'rename', 'setStart', 'setSectionStart', 'schedule', 'setStyle',
  'questionStatus', 'setChimes', 'setPreShow', 'setRehearsal', 'restore', 'setTz',
  'setViewPassword', 'resetViewers', 'rotateReadKey', 'rotateRoleKey',
  'nameConn', 'closeConn',
];
// Actions each role may send. The control key may send every action.
export const ROLE_ACTIONS = {
  control: '*',
  operator: ['start', 'pause', 'reset', 'next', 'prev', 'adjust', 'fixDelay', 'blackout'],
  moderator: ['questionStatus'],
  read: [],
};
// Every screen a request can ask for, and which roles open it.
export const SCREENS = ['control', 'operator', 'moderator', 'output', 'agenda', 'ask', 'full'];
export const ROLE_SCREENS = {
  control: ['control', 'operator', 'moderator', 'output', 'agenda', 'ask', 'full'],
  operator: ['operator', 'output', 'agenda', 'ask', 'full'],
  moderator: ['moderator', 'output', 'agenda', 'ask'],
  read: ['output', 'agenda', 'ask', 'full'],
};
export const can = (role, type) => ROLE_ACTIONS[role] === '*' || (ROLE_ACTIONS[role] || []).includes(type);
export const canOpen = (role, screen) => (ROLE_SCREENS[role] || []).includes(screen);
