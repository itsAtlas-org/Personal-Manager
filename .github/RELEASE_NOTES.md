PM **v3.408.1-alpha** brings your files, mail, calendar and notes together in one app, on your own computer.

**Already have PM?** You don't need to download it again. PM tells you when there is an update, and how to get it.

## Download

| Your computer | File |
| --- | --- |
| 🪟 **Windows** | [**PM for Windows**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_x64-setup.exe) |
| 🍎 **Mac** with an Apple chip, macOS 14 or newer | [**PM for Mac**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_aarch64.dmg) |
| 🐧 **Linux** | [**AppImage**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_amd64.AppImage), which updates itself |
| 🐧 **Linux**, as a package | [**rpm**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM-3.408.1-alpha-1.x86_64.rpm) for Fedora, [**deb**](https://github.com/itsAtlas-org/Personal-Manager/releases/download/v3.408.1-alpha/PM_3.408.1-alpha_amd64.deb) for Ubuntu, Debian and Mint |

PM isn't signed for Windows or Mac yet, so those warn you the first time. Press your system to see what to do:

<details>
<summary><b>Windows: the first start</b></summary>

1. Run the file you downloaded.
2. If a blue box says **Windows protected your PC**, press **More info**, then **Run anyway**.

If **Smart App Control** blocks PM: it only runs apps that are signed or that it knows, and it can't make an exception for one app. To use PM, turn it off in **Windows Security › App & browser control**. That turns it off for every app, so if you'd rather keep it, wait until PM is signed.

</details>

<details>
<summary><b>Mac: the first start, and older Macs</b></summary>

1. Open the file and drag **PM** to **Applications**.
2. Open PM. macOS blocks it the first time.
3. Go to **System Settings › Privacy & Security**, scroll down to **Security** and press **Open Anyway**.

If macOS says **PM is damaged** and there is no **Open Anyway**, that is the missing signature too. This command in Terminal lifts the block for PM alone: `xattr -dr com.apple.quarantine /Applications/PM.app`

**macOS 13 or older:** update macOS first. PM no longer comes out for **Intel Macs**. [More about older Macs](https://github.com/itsAtlas-org/Personal-Manager#installing-on-macos)

</details>

<details>
<summary><b>Linux: how to install</b></summary>

| File | Install |
| --- | --- |
| AppImage | `chmod +x PM_*.AppImage`, then `./PM_*.AppImage` |
| rpm | `sudo dnf install ./PM-*.rpm` |
| deb | `sudo apt install ./PM_*.deb` |

PM runs on Ubuntu 22.04, Debian 12, Linux Mint 21 or newer, and on any current Fedora. [Which ones it was tried on](https://github.com/itsAtlas-org/Personal-Manager#installing-on-linux)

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

**Good to know**

- Have the same PM on every computer and account that shares your vault or your backups. An older one can't open what this version has used.
- The Review tab moved: new files now wait in **Documents**, under **To review**.
- PM now notes its own failures, on your computer only. It notes what you do only if you say yes.

## Is it the real PM?

- PM comes only from this address: `github.com/itsAtlas-org/Personal-Manager`. Don't install it from anywhere else.
- Nobody from PM will ever ask for your passphrase, by mail or on a website.

---

PM is an **alpha**, so expect rough edges, and please [tell us what goes wrong](https://github.com/itsAtlas-org/Personal-Manager/issues). Licences of the software inside PM: `THIRD-PARTY-NOTICES.txt` below, and [more about them](https://github.com/itsAtlas-org/Personal-Manager#third-party-software).
