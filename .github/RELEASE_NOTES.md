PM **v3.408.1-alpha** brings your files, mail, calendar and notes together in one app, on your own computer.

**Already have PM?** You don't need this page. Open PM and press **Restart now** when it offers the update.

## Download

| Your computer | File |
| --- | --- |
| 🪟 **Windows** | [**PM for Windows**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_x64-setup.exe) |
| 🍎 **Mac** with an Apple chip, macOS 14 or newer | [**PM for Mac**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_aarch64.dmg) |
| 🐧 **Linux**, any | [**AppImage**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_amd64.AppImage), which updates itself |
| 🐧 **Linux**, as a package | [**rpm**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM-3.408.1-alpha-1.x86_64.rpm) for Fedora, [**deb**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_amd64.deb) for Ubuntu, Debian and Mint |

PM isn't signed for Windows or Mac yet, so those warn you the first time. Press your system to see what to do:

<details>
<summary><b>Windows: the first start</b></summary>

1. Run the file you downloaded.
2. If a blue box says **Windows protected your PC**, press **More info**, then **Run anyway**.

If **Smart App Control** blocks PM, PM can't be installed on that computer yet. Smart App Control only runs apps it knows or that are signed, and it has no exceptions. We suggest you leave it on and wait for a signed PM.

</details>

<details>
<summary><b>Mac: the first start, and older Macs</b></summary>

1. Open the file and drag **PM** to **Applications**. If PM is already there, choose **Replace**: everything you have is kept.
2. Open PM. macOS blocks it the first time.
3. Go to **System Settings › Privacy & Security**, scroll down to **Security** and press **Open Anyway**.

If macOS says **PM is damaged** and there is no **Open Anyway**, that is the missing signature too. This command in Terminal lifts the block for PM alone: `xattr -dr com.apple.quarantine /Applications/PM.app`

**macOS 13 or older:** update macOS first, then PM. **Intel Macs** keep the PM they have and get no new versions. [More about older Macs](https://github.com/itsAtlas-org/Personal-Manager#installing-on-macos)

</details>

<details>
<summary><b>Linux: install and update</b></summary>

| File | Install | Update |
| --- | --- | --- |
| AppImage | `chmod +x PM_*.AppImage`, then `./PM_*.AppImage` | By itself |
| rpm | `sudo dnf install ./PM-*.rpm` | Download the new one and install it the same way |
| deb | `sudo apt install ./PM_*.deb` | Download the new one and install it the same way |

Keep the AppImage in a folder of your own, such as `~/Applications`, and don't delete it: that file is the app. [More about Linux](https://github.com/itsAtlas-org/Personal-Manager#installing-on-linux), such as what to do when it mentions FUSE.

</details>

## What's new

- **More mail.** Link Yahoo, Fastmail, GMX, your work or your own domain.
- **Help with writing.** Tell the assistant what a mail should say. It writes, you read it and send it yourself.
- **One sign-in** at Google or Microsoft for your calendar, contacts, files and mail.
- **PM from anywhere.** Your shortcut can open a small window with today's briefing, your tasks and the assistant.
- **German, Hindi and Chinese** words are found in search.
- **Two new mods.** Travel keeps your flights and trips. People Map shows who knows whom.

The full list is in PM, under **What's New**.

**Good to know before you update**

- Update PM on every computer and account that shares your vault or your backups. An older PM can't open them afterwards.
- The Review tab moved: new files now wait in **Documents**, under **To review**.
- PM now notes its own failures, on your computer only. It notes what you do only if you say yes.

## Is it the real PM?

- PM comes only from this address: `github.com/itsAtlas-org/Personal-Manager`. Don't install it from anywhere else.
- Nobody from PM will ever ask for your passphrase, by mail or on a website.

---

PM is an **alpha**, so expect rough edges, and please [tell us what goes wrong](https://github.com/itsAtlas-org/Personal-Manager/issues). Licences of the software inside PM: `THIRD-PARTY-NOTICES.txt` below, and [more about them](https://github.com/itsAtlas-org/Personal-Manager#third-party-software).
