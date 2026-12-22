# PointFlow Pointer

A small browser extension. It lets you point at a problem on any website and paste it into PointFlow, without sharing your screen. It is a separate prototype, and PointFlow works without it.

## Install

1. Open `chrome://extensions`, or `brave://extensions` in Brave.
2. Turn on **Developer mode**.
3. Click **Load unpacked** and choose this `extension` folder.
4. Pin **PointFlow Pointer** to the toolbar.

## Use

1. On a website, click the icon or press **Alt+Shift+P** (**Option+Shift+P** on a Mac).
2. Drag over the problem. A plain click, or Enter, copies the whole view. Esc cancels.
3. Open PointFlow, click inside it, and paste.
4. Click **Mark whole screenshot** and write your note.

If the shortcut does nothing, set it under `chrome://extensions/shortcuts`.

## Good to know

- The picture is taken when you press the shortcut, so an open menu is in it even if the page then closes the menu.
- It can read a page only after you click the icon or press the shortcut there. It makes no network requests and stores nothing.
- Some pages do not allow copying. Use **Save picture** and drop the file into PointFlow.
- It cannot run on browser pages such as `chrome://` or on the extension store.
