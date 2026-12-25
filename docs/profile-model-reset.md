# Reset a profile's model override or skills

## Model override

By default, `profile import` keeps the existing model when the input omits
`model`. A valid model string replaces it. To remove the override, omit
`model` and pass `--reset-model`. Neither `null` nor an empty string is a reset.

To change only the model of an existing ephemeral named `checker`, save
this minimal profile as `profile.json`:

```json
{ "version": 1, "id": "checker" }
```

Validate first, then save and check the export:

```sh
openclaw clawsquads profile import --manifest squad.json --file profile.json --reset-model
openclaw clawsquads profile import --manifest squad.json --file profile.json --reset-model --write
openclaw clawsquads profile export --manifest squad.json
```

The first command does not write. After the second, the exported profile
has no `model` field. This removes the profile override, not any model
defaults. Other supplied fields still merge as usual.

An ephemeral spawn still needs an explicit `provider/model` key. For a legacy
profile without a saved model, pass an allowed explicit key on the spawn.

Use `--tier specialist` for a specialist or `--profile-id <id>` to select
a profile in a bundle. Reset fails if the selected profile supplies a model
or does not already exist in the target tier.

## Skills

By default, omitting `skills` or supplying `"skills": []` keeps the existing
skills. A nonempty list replaces them. To clear the list, use the same minimal
profile with `--reset-skills`. The selected profile must already exist in the
target tier. A nonempty list, `null`, or a string cannot be used with this flag.

For a prompt-only migration, include the new `brief` in the ephemeral profile:

```json
{ "version": 1, "id": "checker", "brief": "Check the summary for missing details." }
```

```sh
openclaw clawsquads profile import --manifest squad.json --file profile.json --reset-skills
openclaw clawsquads profile import --manifest squad.json --file profile.json --reset-skills --write
```

The first command validates without writing. The second updates the brief
and removes `skills` from the profile and its export. It leaves the model
and tool permissions unchanged. Add `--reset-model` to both commands to
remove the model override as well.

## Undo

If the import is still the latest manifest change, undo the entire import with
`openclaw clawsquads history undo --manifest squad.json`.
