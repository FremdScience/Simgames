/**
 * Save-file migrations. Every time the save format changes:
 *   1. bump SAVE_VERSION,
 *   2. add MIGRATIONS[oldVersion] that converts an old save object into the new shape,
 *   3. commit a fixture save from the old version under tests/fixtures/ (the test suite
 *      loads every fixture, so old saves keep working forever).
 */

export const SAVE_VERSION = 1;

export type Migration = (save: any) => any;

/** MIGRATIONS[v] upgrades a version-v save to version v+1. */
export const MIGRATIONS: Record<number, Migration> = {
  // Example for the future:
  // 1: (save) => { save.state.water = ...; return save; },
};

export class SaveVersionError extends Error {}

export function runMigrations(save: any, migrations: Record<number, Migration> = MIGRATIONS, target = SAVE_VERSION): any {
  if (!save || typeof save !== 'object' || save.format !== 'simbuilder') {
    throw new SaveVersionError('This is not a SimBuilder save file.');
  }
  let v = Number(save.version);
  if (!Number.isInteger(v) || v < 1) throw new SaveVersionError('Save file has an invalid version number.');
  if (v > target) {
    throw new SaveVersionError(`This save was made by a newer version of SimBuilder (save v${v}, game supports v${target}).`);
  }
  while (v < target) {
    const m = migrations[v];
    if (!m) throw new SaveVersionError(`No migration from save version ${v}.`);
    save = m(save);
    v++;
    save.version = v;
  }
  return save;
}
