# FollowSweep

A Chrome extension for going through everyone you follow on X, one card at a time. Swipe right to keep, left to unfollow. Your progress is saved, so you can stop and come back whenever you like.

Fork of [katiewav/followsweep](https://github.com/katiewav/followsweep).

## Install

1. Open `chrome://extensions` and turn on **Developer mode**.
2. Click **Load unpacked** and choose this folder. If it's already loaded, click its reload icon.
3. Reload any X tabs that were already open.
4. Click the FollowSweep icon. It opens as a full page.

## Use

- **Scan following** opens X in a side window and scrolls your list. Keep that window visible until it closes. Scan again any time to pick up new follows; your choices are kept.
- **Swipe**: drag the card, use the buttons, or press `←` unfollow, `→` keep, `↓` later, `Z` undo, `P` open profile.
- **Suggestions** lists accounts that look inactive, bot-like, very noisy, suspended or deleted, with the reasons.
- **Check last posts** opens 25 to 100 profiles, about 6 seconds each, to find when they last posted. FollowSweep also picks up post dates as you browse X normally.
- **To unfollow** opens each profile with X's own Unfollow box showing. You click Unfollow, and it moves on.
- **Everyone** has search, CSV export and reset.

## What it won't do

It never clicks X's final Unfollow button. X's rules prohibit automated unfollowing. They also prohibit scripting the X website, and the scan and the last-post check do scroll and open pages for you, so use them sparingly and at your own risk.

## Privacy

Everything is stored in Chrome on your computer. The extension only has access to x.com and twitter.com and sends your data nowhere. Removing the extension deletes the data, so export a CSV first if you want a record.

## Code

| File | Job |
| --- | --- |
| `app/` | The swipe page |
| `signals.js` | Suggestion rules and thresholds, easy to adjust |
| `background.js` | Saves data and runs the side window |
| `x/inject.js` | Reads the responses X's page already receives |
| `x/content.js` | Scrolls the list and opens the Unfollow box |

If scanning stops working, X has probably changed its response format: start with `person()` in `x/inject.js`.

## License

MIT. Not affiliated with X Corp.
