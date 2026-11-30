# Features

A guide to what this fork adds to the TeddyCloud web UI, and what admins and users see.
Everything here needs the [BFF sidecar](../README.md); without it, the UI behaves like
upstream teddycloud_web. How it works under the hood is in
[ARCHITECTURE.md](ARCHITECTURE.md).

The screenshots use sample data only: users `alice` and `bob`, generated sample Tonies
and a simulated box.

| Feature | Admin | User |
|---|---|---|
| [Login, users and roles](#login-users-and-roles) | manages accounts | signs in, changes own password |
| [My Tonies](#my-tonies) | sees all Tonies | sees own and shared Tonies |
| [Boxes and box owners](#boxes-and-box-owners) | assigns boxes to owners | sees own box, changes its basic settings |
| [Owners, shared Tonies and auto-assignment](#owners-shared-tonies-and-auto-assignment) | assigns, shares, resolves notices | gets new Tonies automatically, sees own notices |
| [Notes, categories and custom names](#notes-categories-and-custom-names) | everything | on own Tonies |
| [Model gallery: custom Tonie models and images](#model-gallery-custom-tonie-models-and-images) | creates and edits | sees the result |
| [Song metadata, covers and tonies-json YAML](#song-metadata-covers-and-tonies-json-yaml) | edits | sees the result; can change the image of own Tonies |
| [Library uploads and deleting own uploads](#library-uploads-and-deleting-own-uploads) | everything | uploads (if allowed), deletes own uploads |

## Login, users and roles

With the BFF configured, the whole UI sits behind a login page. Sessions are kept in an
HttpOnly cookie, and repeated wrong passwords lock the account for a while.

![Login page](img/login.png)

There are two roles:

- **Admin**: sees and changes everything, like a plain TeddyCloud installation.
- **User**: sees their own Tonies and boxes, and only the parts of the core API that are
  safe for them (see [SECURITY.md](SECURITY.md)).

Admins manage accounts under **Settings → Users**: create users, set the role, allow or deny
library uploads (**Library upload**), disable accounts, rename users and reset passwords. The
last admin can't be demoted, disabled or deleted. Every user can change their own password
from the account menu in the header.

![User management](img/users.png)

The first admin is created at startup from `BFF_BOOTSTRAP_ADMIN_USER` and its password
(see the [README](../README.md#configuration)), or with the admin CLI.

## My Tonies

The Tonies page shows an owner badge on every card. Admins can filter by owner and by
category, or toggle **My tonies**. A badge like `bob +1` means the Tonie is shared with one
more person.

![Tonies as admin](img/tonies-admin.png)

A user only sees Tonies they own or that are shared with them, plus filters for their own
categories.

![Tonies as user](img/tonies-user.png)

The info dialog shows the owner, the categories and the notes of a Tonie, read-only.

![Tonie info dialog](img/tonie-info.png)

## Boxes and box owners

Admins assign each Toniebox to an owner on the **Tonieboxes** page. Users see only their own
box, with the last placed Tonie. Its settings dialog is limited to what is safe for a box
owner: volume limits, slap, slap direction and LED. All other box settings stay with the
admin.

![Box as seen by its owner](img/boxes-user.png)

## Owners, shared Tonies and auto-assignment

Tonies belong to an **owner**. Every user is an owner, but owners without a login are
possible too (for example a child without an account). A Tonie has one primary owner and
can be **shared** with co-owners, who may then do everything the owner may do. Only admins
assign and share, in the Tonie's edit dialog.

**Auto-assignment:** when a Tonie without an owner is placed on a box that has an owner, the
Tonie becomes that person's automatically. A Tonie that already belongs to someone else is
never reassigned by itself. Instead, a notice appears under **Tonies → Assignment
notices**, and the previous owner or an admin can hand it over with one click.

![Assignment notices](img/assignment-notices.png)

Users see the notices that concern them and can acknowledge them.

## Notes, categories and custom names

The edit dialog of a Tonie (pencil icon on the card) has these extra sections, below the
upstream fields for source and model:

- **Name**: a custom display name for this one figure (e.g. "Alice's reading lion"),
  without changing the model.
- **Owner** and **Shared with**: admin only.
- **Categories**: global categories such as "Bedtime" or "Favorites"; filterable on the
  Tonies page. Users can create categories and assign them to their own Tonies; renaming
  and deleting categories is admin only.
- **Notes**: free-text notes per Tonie.
- **Figure image**: replace the picture of this figure (PNG, JPEG, GIF or WebP, up to
  5 MB and 4096 × 4096 px). The original stays and can be restored.

![Tonie edit dialog](img/tonie-edit.png)

Users get the same dialog for their own Tonies, without the owner fields. They can also
change the content assignment and the model of their own Tonies.

## Model gallery: custom Tonie models and images

**Tonies → Model gallery** (admin only, `/tonies/model-gallery`; the old path
`/tonies/custom-models` redirects there) is an editor for `tonies.custom.json` through the
BFF: list, search, create, edit and delete models, each with artist, title, tracks, language,
audio IDs and hashes, and a picture. The BFF checks every change and hands it to the core,
which writes `tonies.custom.json` atomically (with backups) and reloads its catalog right away. Upstream's own custom model editor (**Tonies → Custom models**) stays
available for admins next to it.

Below the table, the **image gallery** shows all uploaded images in `custom_img/`, with how
often each one is used. Uploads are checked (type, content, size, 16 to 4096 pixels per side)
and then stored through the core. Images that are still in use can't be deleted.

![Model gallery with custom models and images](img/model-gallery.png)

## Song metadata, covers and tonies-json YAML

A TAF file has no title of its own. In the **Library**, admins can open the metadata dialog of
a file (tags icon, "Edit catalog entry"; the pencil next to it is upstream's own TAF
metadata editor) and set title, artist, album, track list, language, category and a
cover. The audio file is not modified. The BFF stores the data as a catalog entry that
applies to every copy of this content, and any change can be reset.

![Song metadata dialog](img/song-metadata.png)

**YAML for tonies-json** creates a ready-made YAML file in the format of the community
[tonies-json](https://github.com/toniebox-reverse-engineering/tonies-json) catalog, with the
audio ID, hash, size and tracks filled in. You can propose it upstream by hand; nothing is
submitted automatically.

## Library uploads and deleting own uploads

Library uploads, the audio encoder and moves go through the BFF, which records who uploaded
each file. Users need the **Library upload** permission to upload or encode.

![Library](img/library.png)

Users can delete files they uploaded themselves. Files uploaded by others, and files that
existed before this feature, can only be deleted by an admin. If Tonies still play the
file, the dialog warns first. After deleting, those Tonies play their original content
again.

![Delete dialog with warning](img/library-delete.png)

Background: [ADR 0003](adr/0003-users-delete-own-uploads.md).
