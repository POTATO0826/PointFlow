# PointFlow Pointer

A small browser extension. Mark a problem on any website, and it adds the picture to a Jira issue, ready for PointFlow. No screen sharing. It is a separate prototype, and PointFlow works without it.

## Install

1. Open `chrome://extensions`, or `brave://extensions` in Brave.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this `extension` folder.
4. Pin **PointFlow Pointer** to the toolbar.

After an update, click the reload arrow on its card there.

## Use

1. **Mark the problem.** On a website, click the icon or press **Alt+Shift+P** (**Option+Shift+P** on a Mac). Drag a box around the problem, or click once for the whole page.
2. **Choose the Jira issue.** Pick a recent one, search, or paste a key or link. Then click **Send**.
3. **Open PointFlow.** Jira opens on that issue and shows what to click.

Esc cancels. **Copy picture** and **Save picture** work without Jira. If the shortcut does nothing, set it under `chrome://extensions/shortcuts`.

## Privacy

- It can read a website only after you click the icon or press the shortcut there.
- The picture leaves the page only when you press **Send**, and goes only to the Jira issue you chose.
- It uses the Jira sign-in already in your browser and never sees your password. It asks for access to `atlassian.net` for this.
- It remembers only the address of your Jira site.

## Limits

- Jira Cloud only, at an `atlassian.net` address.
- PointFlow offers the first three pictures of an issue. When yours is not among them, Jira shows a **Copy picture** button so you can paste it instead.
- It cannot run on browser pages such as `chrome://` or on the extension store.
