// Tabula reference library: everything a client needs to take part in a table.
// Plain ES modules, no dependencies; WebCrypto for sealing and signing. GPL-3.0-or-later.
export { canonical, sha256, hashOf, clone, b64, unb64 } from './canonical.js';
export { Validator, SCHEMA_BASE } from './schema.js';
export { PROTOCOL, PROTOCOLS, versionFor, newId, makeEntry, entryHash, sequence, redact, verifyChain } from './envelope.js';
export { select, evalRule, project, detectFormat, visibleProjection, DEFAULT_VISIBILITY } from './projection.js';
export { applyPatch, checkPatch, checkAllowed, lower, lowerEffects, matchPointer, diff, PatchError } from './patch.js';
export { makeDeviceKeys, deviceFromJwk, sealHandout, openHandout, checkReveal, commitment, signEntry, verifyEntry } from './seal.js';
export { seededRoll, rollSeed, checkRoll, parseDice, readRoll } from './dice.js';
export { advanceTime, elapsed, describe } from './calendar.js';
export { ENGINE, createHolding, applyOrder, advanceHolding, stores, holdingFingerprint } from './holding.js';
export { newTable, fold, replay, withSheets, contextFor, tableFingerprint, coreOf, coreFingerprint } from './table.js';
export { roleOf, mayAppend, mayRead } from './authority.js';
export { resolveDeclaration, suggestDowntime, activityOf, evaluate } from './activities.js';
export { TableClient } from './client.js';
export { LiliensternTable, LiliensternHTTP, LiliensternRoom, createParty, invite, takeSeat, partyOf, roomUrl } from './lilienstern.js';
export { modelFromSlots, modelForSlots, readSlot, readPath, pointerOf, originOf, formatOf, effectFor, lowerOnSheet, derivedModelId, groupOf, slugify } from './slots.js';
export { ownCharacterEvent } from './authority.js';
export { TAVERN_ENGINE, TAVERN_TYPE, orderOf, commandOf, attachBody, proposalBody, TavernHolding, TavernDriver, tavernTable, tavernAttaches, effectsOf, pendingOf, isTavernOutput, replayTavern, checkOutputs, leaks, notebookFrom } from './tavern.js';
export { FOLD_FORMAT, RANK as ADVENTURE_RANK, advRef, parseRef, foldAdventure, knownTo, adventureAttaches, plainRefs, refLeaks, markProblem } from './adventure.js';
