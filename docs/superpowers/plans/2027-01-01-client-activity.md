# Client video release checks

1. Apply migrations 0049 and 0050 to an isolated database. Exercise duplicate and out-of-order requests, anonymous and verified playback, owner exclusions, and notification preferences with simulated mail.
2. Use a synthetic video in a signed-out browser. Seek across an interval, replay a section, click a test next step, then watch to the end at double speed. Compare raw intervals, elapsed time and completion. Confirm the original player still works.
3. Render a sample with a synthetic email both on screen and in its introduction. Check for separate warnings and verify that publishing without acknowledgement is rejected. Repeat with recognition unavailable to check the manual review path.
4. Verify that the signed-out library reveals no title, poster or address. Verify membership, expiry and revocation with separate synthetic recipients. Run the full suite, type check, lint and production build.
5. Before an approved release, check active media jobs and wait for an idle worker. Apply the additive migrations before starting the new application. Verify health, queue startup, rendering and playback with disposable content. Leave real shared links out of smoke tests.
6. For a rollback, drain the worker and restore the prior application without dropping the new tables or columns. Library URLs require the new application. Avoid distributing them until smoke checks pass.
