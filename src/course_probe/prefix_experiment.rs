//! Full serialized-state check on a captured decision, including alternate RNG seeds.
use super::*;
use std::path::Path;
use tetanes_core::control_deck::Config;

fn bytes(deck: &ControlDeck) -> Vec<u8> {
    let mut bytes = vec![0; deck.serialized_state_len().unwrap()];
    deck.serialize_state_into(&mut bytes).unwrap();
    bytes
}

#[test]
#[ignore = "set MARIO_PREFIX_FIXTURE to a recording with prefix-inputs.json and entrance.state"]
fn prefix_tree_matches_recorded_moves() {
    let directory = std::env::var("MARIO_PREFIX_FIXTURE").unwrap();
    let dir = Path::new(&directory);
    let input: serde_json::Value =
        serde_json::from_slice(&std::fs::read(dir.join("prefix-inputs.json")).unwrap()).unwrap();
    let moves: Vec<Maneuver> = serde_json::from_value(input["moves"].clone()).unwrap();
    let recorded: Vec<usize> = serde_json::from_value(input["frames"].clone()).unwrap();
    let mut deck = ControlDeck::with_config(Config::default());
    deck.load_rom_path(input["rom"].as_str().unwrap()).unwrap();
    let saved = std::fs::read(dir.join("entrance.state")).unwrap();
    let state = saved
        .strip_prefix(b"NESFRAME1")
        .map(|b| &b[256 * 240 * 4..])
        .unwrap_or(&saved);
    deck.load_state(state).unwrap();
    deck.set_headless_mode(HeadlessMode::NO_VIDEO | HeadlessMode::NO_AUDIO);

    let tasks: Vec<_> = (0..moves.len())
        .flat_map(|i| (0..3).map(move |k| (i, Some(k))))
        .collect();
    let slots: Vec<_> = tasks.iter().map(|_| Mutex::new(None)).collect();
    let work = prefix::simulate(&deck, &moves, &tasks, &slots, 4, None).unwrap();
    assert!(work.emulated_frames < work.logical_frames);
    for ((i, seed), slot) in tasks.into_iter().zip(slots) {
        let mut base = deck.clone();
        seed_rng(&mut base, seed.unwrap(), moves[i].rng_samples);
        let (expected, frames, path) = run_single(
            base,
            &moves[i],
            MoveTrace {
                rows: None,
                move_index: i,
            },
            seed,
        )
        .unwrap();
        let (actual, tree_frames, tree_path) = slot.into_inner().unwrap().unwrap();
        if seed == Some(0) {
            assert_eq!(frames, recorded[i]);
        }
        assert_eq!(frames, tree_frames);
        assert_eq!(path, tree_path);
        assert!(
            bytes(&expected) == bytes(&actual),
            "machine state, seed {seed:?}, move {i}"
        );
    }
}
