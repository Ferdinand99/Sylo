# Changelog

## [5.5.1](https://github.com/Ferdinand99/Sylo/compare/v5.5.0...v5.5.1) (2026-12-29)


### Bug Fixes

* **discord:** send file uploads through the native multipart encoder ([#465](https://github.com/Ferdinand99/Sylo/issues/465)) ([ce35e64](https://github.com/Ferdinand99/Sylo/commit/ce35e64052160b22aad5b83510e4e56b571f0401)), closes [#462](https://github.com/Ferdinand99/Sylo/issues/462)
* **logging:** explain failed uploads of deleted image copies ([#463](https://github.com/Ferdinand99/Sylo/issues/463)) ([8ca8cd2](https://github.com/Ferdinand99/Sylo/commit/8ca8cd265e5c594dade6fb069a57efcd3e1019f7)), closes [#462](https://github.com/Ferdinand99/Sylo/issues/462)

## [5.5.0](https://github.com/Ferdinand99/Sylo/compare/v5.4.1...v5.5.0) (2026-12-28)


### Features

* **dashboard:** see, leave and block the servers your bot is in ([#458](https://github.com/Ferdinand99/Sylo/issues/458)) ([c01b9f1](https://github.com/Ferdinand99/Sylo/commit/c01b9f154a4ab563598a8a4402f0ccc0a86f1121))

## [5.4.1](https://github.com/Ferdinand99/Sylo/compare/v5.4.0...v5.4.1) (2026-12-13)


### Bug Fixes

* **logging:** show attachments of deleted messages and offer image copies ([#451](https://github.com/Ferdinand99/Sylo/issues/451)) ([b3698aa](https://github.com/Ferdinand99/Sylo/commit/b3698aa7eb22207b45680ff1017b15475d333109))

## [5.4.0](https://github.com/Ferdinand99/Sylo/compare/v5.3.1...v5.4.0) (2026-12-12)


### Features

* **applications:** a private discussion thread with the applicant ([7e82165](https://github.com/Ferdinand99/Sylo/commit/7e8216560fa963c7d52c608e9ab36bcc7fb4ae03))
* **applications:** choose the icon on each form's panel button ([c0dfb3d](https://github.com/Ferdinand99/Sylo/commit/c0dfb3d20e65de169a6d4e631886a9177ff66b6c))
* **applications:** several panels, each with its own channel, title, text and forms ([d0741af](https://github.com/Ferdinand99/Sylo/commit/d0741af8412b2dcd399e4c791f792cd92e14abbb))
* live role while members stream, and an online members counter (Presence intent) ([9ca996a](https://github.com/Ferdinand99/Sylo/commit/9ca996aff3ec6e4d90b1ead22758bc1f07366848))
* **suggestions:** read the full suggestion and see author names in the dashboard ([5968a99](https://github.com/Ferdinand99/Sylo/commit/5968a99d6c66c99dd0288c0e3b6d39090553fb90))
* **tickets:** core logic, live-update hub and images for web tickets ([45e7c22](https://github.com/Ferdinand99/Sylo/commit/45e7c228d7971d86140442ed4495d8fb55cc462c))
* **tickets:** data layer for web tickets ([4b04559](https://github.com/Ferdinand99/Sylo/commit/4b045591f44fd55d9a2a1be6ce5c8deef3db9f61))
* **tickets:** member API and member pages for web tickets ([3349897](https://github.com/Ferdinand99/Sylo/commit/33498978fa893da32ec0e09c6deab8dfd9b30ee3))
* **tickets:** settings, panels, link, Fluxer and docs for web tickets ([3a9aebd](https://github.com/Ferdinand99/Sylo/commit/3a9aebd09ee1593bab40633b3ac58faaa774d539))
* **tickets:** staff API and shared inbox for DM and web tickets ([9dab419](https://github.com/Ferdinand99/Sylo/commit/9dab41910d92ea3c1ae9489c68fe42bf36c3a4f4))


### Bug Fixes

* **applications:** name the refused menu form, and stop thread setup on a decision ([e5fcae1](https://github.com/Ferdinand99/Sylo/commit/e5fcae1f19fd897e1137207c57e502ad979a0081))
* **applications:** no orphan discussion thread, and review round 2 nits ([b978dfd](https://github.com/Ferdinand99/Sylo/commit/b978dfdd5ce9617873c3a9fd089098aeac49a1dd))
* **applications:** review round 1 for panels, icons and the discussion thread ([2a4098d](https://github.com/Ferdinand99/Sylo/commit/2a4098dea8042e629d98c217a787f220c7fd20a3))
* **dashboard:** batch and bound the name lookup, keep temporary errors out of the not-found memory ([f193ea8](https://github.com/Ferdinand99/Sylo/commit/f193ea8c247b23ab0b161a0fe794c0e3a3dc2e1d))
* **dashboard:** name missing intents as the Developer Portal does, and show a blocked switch as off ([c73d672](https://github.com/Ferdinand99/Sylo/commit/c73d672a3be38912f19ee7f85ab1cab9304f643e))
* **dashboard:** show names instead of ids for applicants, temporary roles, shop and counting ([0329346](https://github.com/Ferdinand99/Sylo/commit/032934649845021f27ae6df0a10978d0ec41aa23))
* **deps:** update ws for GHSA-37g9-w4hg-h9qr ([#426](https://github.com/Ferdinand99/Sylo/issues/426)) ([4245bdd](https://github.com/Ferdinand99/Sylo/commit/4245bdd5a65f41e6a12125b6e0027b0b76b9fc85))
* findings from the Chrome test of 5.4 ([9c0afdb](https://github.com/Ferdinand99/Sylo/commit/9c0afdb91a5d43402951452fb0a9b6148f5402f9))
* findings from the Discord and Fluxer client tests of 5.4 ([5ec2c57](https://github.com/Ferdinand99/Sylo/commit/5ec2c5798a5b804043f6ce5484ab4f75b2a4b2ae))
* **live-role:** keep the live role powerless and at the bottom of the role list ([9e4555d](https://github.com/Ferdinand99/Sylo/commit/9e4555d827e17c6eab1436fd0949fd6a70877235))
* **live-role:** keep the Presence intent off by default ([6adccac](https://github.com/Ferdinand99/Sylo/commit/6adccaca50fa1a3ee4cb1f0c10e2f36f15cfa35b))
* **live-role:** one list of powerful permissions, and take an unsafe role off its holders ([9eec7dc](https://github.com/Ferdinand99/Sylo/commit/9eec7dc6acb10c13d84cff6d72ba427b07bc8687))
* **live-role:** use only a role Sylo creates, stop before mass removals, and do nothing without both intents ([9b8d376](https://github.com/Ferdinand99/Sylo/commit/9b8d3766c8bf172f0e558731c58b3d541be093c0))
* **migrate:** copy in one transaction, keyset chunks, test the table order ([#429](https://github.com/Ferdinand99/Sylo/issues/429)) ([5e53a6a](https://github.com/Ferdinand99/Sylo/commit/5e53a6a1d17450eff7ee59a96255755965f36cdf))
* **suggestions:** rate limit staff decisions from the dashboard ([#439](https://github.com/Ferdinand99/Sylo/issues/439)) ([c73705f](https://github.com/Ferdinand99/Sylo/commit/c73705f67aa87748e8b70459a3e97274ec73b95f))
* **tickets:** accept real ticket ids in the member page's API paths ([70d6af6](https://github.com/Ferdinand99/Sylo/commit/70d6af6eb941fb95206c2541e65a34a89d5a79eb))
* **tickets:** bound upload and lock waits, separate stream caps, tidy GIFs and the DM picker ([acfccb2](https://github.com/Ferdinand99/Sylo/commit/acfccb29e8d8e84e560bcb922d524eec51bb89c0))
* **tickets:** browser smoke and final review fixes ([ee7ae60](https://github.com/Ferdinand99/Sylo/commit/ee7ae6091674514ab34de82352514d0c28c9f5ea))
* **tickets:** lock the ticket for replies and closes, harden the hub, GIFs and uploads ([bc377bf](https://github.com/Ferdinand99/Sylo/commit/bc377bfe5f4b8b772575605b039a3c5d122b1dfb))
* **tickets:** member page fixes from review ([597499a](https://github.com/Ferdinand99/Sylo/commit/597499a4fcfa19886176bce52452dcf67f598e28))
* **tickets:** refuse ids past int32, scope notesFor to the server, state the upgrade assertion ([c6263a5](https://github.com/Ferdinand99/Sylo/commit/c6263a519c350869cc362fd189b986922345334d))
* **tickets:** scope member reads in the data layer and close the review findings ([09c2e42](https://github.com/Ferdinand99/Sylo/commit/09c2e42255eada8e67cc8e7fcbb9a40706f7180c))
* **tickets:** staff inbox fills the content area ([2b244f9](https://github.com/Ferdinand99/Sylo/commit/2b244f98cdcc0fcdca35081938d90e0eaa1f6bb1))
* **tickets:** staff inbox fixes from review ([74af04c](https://github.com/Ferdinand99/Sylo/commit/74af04c8d8adf334cf3cf9e645bab884e0837230))

## [5.3.1](https://github.com/Ferdinand99/Sylo/compare/v5.3.0...v5.3.1) (2026-11-28)


### Bug Fixes

* **update:** say which container Wise Wren has an update for ([#415](https://github.com/Ferdinand99/Sylo/issues/415)) ([d389647](https://github.com/Ferdinand99/Sylo/commit/d38964723a23169b9c3afe900c82b3cf96c0fffe))

## [5.3.0](https://github.com/Ferdinand99/Sylo/compare/v5.2.2...v5.3.0) (2026-11-28)


### Features

* **bridge:** link a Discord channel to a Fluxer channel ([#385](https://github.com/Ferdinand99/Sylo/issues/385)) ([4289302](https://github.com/Ferdinand99/Sylo/commit/4289302a595cab1f54319ca7499dddbcf71f596e))
* **dashboard:** mark the bridge and the server mirror as beta ([#407](https://github.com/Ferdinand99/Sylo/issues/407)) ([db74bcc](https://github.com/Ferdinand99/Sylo/commit/db74bccc4a3c5be72f67ec6c8769a331798c9767))
* **dashboard:** update notice for operators with an optional Update now through Wise Wren ([#366](https://github.com/Ferdinand99/Sylo/issues/366)) ([6acd69c](https://github.com/Ferdinand99/Sylo/commit/6acd69ce79a2adc7831951a484c42e9b9b6db481))
* **db:** index a user's open tickets on SQLite too (migration 82) ([#383](https://github.com/Ferdinand99/Sylo/issues/383)) ([c82b2b0](https://github.com/Ferdinand99/Sylo/commit/c82b2b06a757c512afe62560c8a00eda8365410d))
* **mirror:** link mirrored channels through the bridge ([#387](https://github.com/Ferdinand99/Sylo/issues/387)) ([2830f48](https://github.com/Ferdinand99/Sylo/commit/2830f48be6cb270674ab3dc0199b99998f6f77a3))
* **mirror:** mirror a Discord server to Fluxer and keep it in step ([#386](https://github.com/Ferdinand99/Sylo/issues/386)) ([8766de7](https://github.com/Ferdinand99/Sylo/commit/8766de7702314777ab96325e25eede7b93f4e8bb))
* **mirror:** pick the Fluxer server from a list; point the Bridge page to Mirror ([#389](https://github.com/Ferdinand99/Sylo/issues/389)) ([920a8c0](https://github.com/Ferdinand99/Sylo/commit/920a8c040846de4ab6d6b8c6e3057e3a6066d23d))
* **public-pages:** the server's own accent colour and background on its public member pages ([#368](https://github.com/Ferdinand99/Sylo/issues/368)) ([c8e6f28](https://github.com/Ferdinand99/Sylo/commit/c8e6f2861b4c38cb9562dac4355701ad201ca12f))
* **purge:** delete messages older than 14 days too ([#394](https://github.com/Ferdinand99/Sylo/issues/394)) ([4977375](https://github.com/Ferdinand99/Sylo/commit/497737572edb36c157b874bcb2ffc4ce5774c067))
* **web:** focused moderator view for Inbox-level access ([#365](https://github.com/Ferdinand99/Sylo/issues/365)) ([de5b98f](https://github.com/Ferdinand99/Sylo/commit/de5b98f07970db959b70e935385ab37ded1531fa))


### Bug Fixes

* audit leftovers (live-alert batches, DM ticket lookups, event image cache, restore role warning) ([#367](https://github.com/Ferdinand99/Sylo/issues/367)) ([e7b9628](https://github.com/Ferdinand99/Sylo/commit/e7b9628cfe0d5252aa6ca0db656f55072e67324e))
* **bridge:** one configurable link limit for the bridge and the mirror ([#390](https://github.com/Ferdinand99/Sylo/issues/390)) ([d3dbbf3](https://github.com/Ferdinand99/Sylo/commit/d3dbbf375d05a8dadd42c9a7090ec255b93b26cb))
* **dashboard:** show servers the bot joins after sign-in, add Refresh server list ([#388](https://github.com/Ferdinand99/Sylo/issues/388)) ([8ca1681](https://github.com/Ferdinand99/Sylo/commit/8ca16812e5fa72cb56d49ee8c106f681d21a49ec))
* **economy:** keep the line breaks of a shop item description ([#406](https://github.com/Ferdinand99/Sylo/issues/406)) ([0dba2ae](https://github.com/Ferdinand99/Sylo/commit/0dba2ae97929b98ad9cb069a4ad22003092cc234))
* **kick-alerts:** always link to the channel's Kick page ([#380](https://github.com/Ferdinand99/Sylo/issues/380)) ([6e79df6](https://github.com/Ferdinand99/Sylo/commit/6e79df6c63a2916eac6473930e3656301597ec7e))
* **mirror:** recover by itself when Fluxer comes back on a new address ([#408](https://github.com/Ferdinand99/Sylo/issues/408)) ([f418699](https://github.com/Ferdinand99/Sylo/commit/f418699141d17c352ad24a92ad84956020c39ca2))
* **mirror:** role and channel order in the shape Fluxer takes ([#391](https://github.com/Ferdinand99/Sylo/issues/391)) ([e90f603](https://github.com/Ferdinand99/Sylo/commit/e90f60302166de4ded32a9d33ba9e43699c72ca3))
* pick bridge and mirror codes without modulo bias ([#413](https://github.com/Ferdinand99/Sylo/issues/413)) ([ffb7760](https://github.com/Ferdinand99/Sylo/commit/ffb77601ba42b8c7d137462647a5212330a5544a))
* **public-pages:** hold accent text to 4.5:1 on the panel over a background picture ([#410](https://github.com/Ferdinand99/Sylo/issues/410)) ([6b8b563](https://github.com/Ferdinand99/Sylo/commit/6b8b5631b29ed6b9c60543a66d37161e9c4c1419))
* **public-pages:** keep the line breaks a server admin types in forms and appeals ([#403](https://github.com/Ferdinand99/Sylo/issues/403)) ([9087f99](https://github.com/Ferdinand99/Sylo/commit/9087f99e3cb9bdbdc91d47d61941b59a47df5824))
* **youtube-alerts:** only announce a live stream owned by the watched channel (v5.3) ([#381](https://github.com/Ferdinand99/Sylo/issues/381)) ([1a6ed4f](https://github.com/Ferdinand99/Sylo/commit/1a6ed4f99b4aa0b5198459ec8a41798f166c505e))

## [5.2.2](https://github.com/Ferdinand99/Sylo/compare/v5.2.1...v5.2.2) (2026-11-16)


### Bug Fixes

* **kick-alerts:** always link to the channel's Kick page ([#379](https://github.com/Ferdinand99/Sylo/issues/379)) ([79526b4](https://github.com/Ferdinand99/Sylo/commit/79526b44a33f9acf14d59aecba0e6c843568fba9))
* **youtube-alerts:** only announce a live stream owned by the watched channel ([#378](https://github.com/Ferdinand99/Sylo/issues/378)) ([09695fb](https://github.com/Ferdinand99/Sylo/commit/09695fb7b1233b15cc3497b0c350df32353f854d))

## [5.2.1](https://github.com/Ferdinand99/Sylo/compare/v5.2.0...v5.2.1) (2026-11-16)


### Bug Fixes

* **honeypot:** count every catch in the bait embed's channel ([#372](https://github.com/Ferdinand99/Sylo/issues/372)) ([b54fe45](https://github.com/Ferdinand99/Sylo/commit/b54fe4554c0b96bd503183b1726c49ac616aa4ad))
* **live-alerts:** retry a failed Twitch/Kick poll once and log a run of failures once ([#374](https://github.com/Ferdinand99/Sylo/issues/374)) ([51538e1](https://github.com/Ferdinand99/Sylo/commit/51538e16c965046b739482693ddab54986147060))
* **youtube-alerts:** treat feed 404 and 5xx as transient instead of logging an error per poll ([#370](https://github.com/Ferdinand99/Sylo/issues/370)) ([8a19af7](https://github.com/Ferdinand99/Sylo/commit/8a19af7a7a5a137c974b33fdd9e5062fe48d3f54))

## [5.2.0](https://github.com/Ferdinand99/Sylo/compare/v5.1.2...v5.2.0) (2026-11-15)


### Features

* **dashboard:** dashboard access levels ([#344](https://github.com/Ferdinand99/Sylo/issues/344)) ([4aa149b](https://github.com/Ferdinand99/Sylo/commit/4aa149b58a7dd444dc2c0af2dc935c8215d2555d))
* **dashboard:** import and duplicate need the Edit level, and never carry the dashboard access roles ([eac01bf](https://github.com/Ferdinand99/Sylo/commit/eac01bf4c63c16713ac5572d2f1977941f40dff5))
* **dashboard:** import, duplicate and message templates ([#345](https://github.com/Ferdinand99/Sylo/issues/345)) ([d46bb99](https://github.com/Ferdinand99/Sylo/commit/d46bb998fc4a0d11bbcae5829e72c55e2e040b2f))
* **dashboard:** needs attention, module cards, grouped navigation, mentions and live preview ([#326](https://github.com/Ferdinand99/Sylo/issues/326)) ([4dc04d6](https://github.com/Ferdinand99/Sylo/commit/4dc04d6eb9d8adceee03eb429089e0547aff31f2))
* **dashboard:** review fixes and polish ([#346](https://github.com/Ferdinand99/Sylo/issues/346)) ([e61d9ea](https://github.com/Ferdinand99/Sylo/commit/e61d9ea82c45b3249289ba6bfd4ce18ba0cd3a48))
* **dashboard:** setup wizard ([#343](https://github.com/Ferdinand99/Sylo/issues/343)) ([03ad599](https://github.com/Ferdinand99/Sylo/commit/03ad59952f9833b74faa05e7d71da5481011a63a))
* **ios:** full dashboard parity and the 5.2 features for app 1.2 ([#357](https://github.com/Ferdinand99/Sylo/issues/357)) ([4e4d202](https://github.com/Ferdinand99/Sylo/commit/4e4d202ad379d7bcf51cf3536a908425afbd21b7))
* **ios:** manage the Sylo 5.1 modules from the app ([#318](https://github.com/Ferdinand99/Sylo/issues/318)) ([084c7f7](https://github.com/Ferdinand99/Sylo/commit/084c7f7e2ab63c8419b5b5361406e7aab5403e73))
* **mobile:** advertise the 5.2 dashboard features to the app ([724ee9d](https://github.com/Ferdinand99/Sylo/commit/724ee9d1803c8ae1c44bd4df1aff95b704b4a9aa))


### Bug Fixes

* **dashboard:** access history names, operator import of owner-only modules, mobile docs ([#352](https://github.com/Ferdinand99/Sylo/issues/352)) ([0421ca6](https://github.com/Ferdinand99/Sylo/commit/0421ca6748e0834977bec06c15c2e73ef4a805b0))
* **dashboard:** clear the command palette's close timer on unmount ([#363](https://github.com/Ferdinand99/Sylo/issues/363)) ([1b29077](https://github.com/Ferdinand99/Sylo/commit/1b290773f366ed8724ff33aa9db7226f2c6e46ea))
* **dashboard:** setup wizard on access levels, and checks privacy against the channel as the platform has it ([e3c90ad](https://github.com/Ferdinand99/Sylo/commit/e3c90ad03d91b25b33b6548d9bf3e88246f2e703))
* escape the member id in the audit regex and only dispatch known inbox kinds ([#360](https://github.com/Ferdinand99/Sylo/issues/360)) ([ff1cd34](https://github.com/Ferdinand99/Sylo/commit/ff1cd34f3ee7bff38a218cfb77065b707cb9c800))
* **messages:** pass the mention policy through a channel move ([f3d8683](https://github.com/Ferdinand99/Sylo/commit/f3d868300057857a57ecb7d4ed5192b37614747a))
* **mobile:** name this server in the app's sign-in and connect callbacks ([#353](https://github.com/Ferdinand99/Sylo/issues/353)) ([e695d60](https://github.com/Ferdinand99/Sylo/commit/e695d602f0ed413beb3801231d4616abe7bf70f2))
* **search:** keep the inbox lookups in a Map ([#361](https://github.com/Ferdinand99/Sylo/issues/361)) ([47f7625](https://github.com/Ferdinand99/Sylo/commit/47f76254a8de1aab4d417ce820df667688ae2126))
* **search:** select the inbox lookup with a switch ([#362](https://github.com/Ferdinand99/Sylo/issues/362)) ([2e295f8](https://github.com/Ferdinand99/Sylo/commit/2e295f803687b16a60f92ab966635896cea512ec))
* **security:** authz ([#355](https://github.com/Ferdinand99/Sylo/issues/355)) ([21b2332](https://github.com/Ferdinand99/Sylo/commit/21b233243e02846a845e7ccea02bd52f858ef0e2))
* **security:** availability ([#356](https://github.com/Ferdinand99/Sylo/issues/356)) ([686371a](https://github.com/Ferdinand99/Sylo/commit/686371a10f296bcd0caf8c5514cf87b70dab5be1))
* **security:** privacy ([#354](https://github.com/Ferdinand99/Sylo/issues/354)) ([415edb7](https://github.com/Ferdinand99/Sylo/commit/415edb7463c7584a340512c58d9673c20fe9f25e))
* **shop:** a purchase whose member runs /forget at the same moment is refused, not a TypeError ([#348](https://github.com/Ferdinand99/Sylo/issues/348)) ([3cb5f05](https://github.com/Ferdinand99/Sylo/commit/3cb5f05d613fb30fdbaaf93083ffe4675cd443e1))

## [5.1.2](https://github.com/Ferdinand99/Sylo/compare/v5.1.1...v5.1.2) (2026-11-14)


### Bug Fixes

* do not wait for the verify message check on join, and coalesce the checks ([f577a4f](https://github.com/Ferdinand99/Sylo/commit/f577a4fa143fbe774502095ec111c07fedec1d7f))
* hotfix 5.1.2 (shop role-grant check, verify/honeypot repost) ([#349](https://github.com/Ferdinand99/Sylo/issues/349)) ([58d46f4](https://github.com/Ferdinand99/Sylo/commit/58d46f49af9d7600ad53b5807ce47427ac875bd1))
* repost the verify and honeypot messages only when they are gone ([fa5c2f2](https://github.com/Ferdinand99/Sylo/commit/fa5c2f25251aef664c48b3d28ddb350482e9aef2))
* **security:** await the role-grant check on shop role items ([905b0ba](https://github.com/Ferdinand99/Sylo/commit/905b0ba3687170a2b1fef5ae18b87d7c22f580de))
* **security:** check the role when a shop item is resumed, and never sell Administrator, Manage Server or Manage Roles ([fc9ee58](https://github.com/Ferdinand99/Sylo/commit/fc9ee58edbffd2fc37e5563416aa78eb1d924912))
* **web:** pass a failed ticket access lookup to the error handler ([228d7ac](https://github.com/Ferdinand99/Sylo/commit/228d7aca55c203e84daa8db9b631af58e0770902))

## [5.1.1](https://github.com/Ferdinand99/Sylo/compare/v5.1.0...v5.1.1) (2026-11-12)


### Bug Fixes

* list every 5.1 change on the What's new page ([#316](https://github.com/Ferdinand99/Sylo/issues/316)) ([bd20e40](https://github.com/Ferdinand99/Sylo/commit/bd20e408016c6c3c535fffdaf32b50c9ff4a4558))

## [5.1.0](https://github.com/Ferdinand99/Sylo/compare/v5.0.0...v5.1.0) (2026-11-12)


### Features

* Introductions module: members answer a few questions in DMs and get a membership card in the intro channel, with role groups (for example Country or Age) that stay up to date, and an {intro} placeholder for the welcome message
* Economy module (beta): a server currency earned by chatting, voice time, /daily and /work, with cash and a bank, /pay, an optional /rob (off by default) and /economy-leaderboard
* Economy shop: temporary roles, permanent roles and custom items with /shop, /buy and /inventory, plus a members-only web shop on the dashboard
* Economy in the dashboard: balances, inventories, refunds and a purchase log, with a ledger of every change and a short cooldown record kept after /forget
* Giveaways can charge an entry fee and pay a currency prize when the Economy module is on
* Applications module: Appy-style forms answered in DMs or on the web (chosen per form), with requirements, accept and deny, roles, custom messages, panels and CSV/JSON export
* Suggestions: decided suggestions can stay in their channel with a copy in the log channel, and moved suggestions can be moved back from the dashboard
* Postgres driver 4.1


### Bug Fixes

* edits and deletes on Fluxer work by message id, and a message that is gone is recognised the same way on Discord and Fluxer
* temporary roles notice a member or role that no longer exists on Fluxer
* the Postgres start-up runs one statement at a time, so a restart can no longer deadlock with running queries

## [5.0.0](https://github.com/Ferdinand99/Sylo/compare/v4.10.0...v5.0.0) (2026-11-07)


### ⚠ BREAKING CHANGES

* one dashboard: the classic dashboard is removed; every page now lives in the new dashboard, and old links redirect to their new place

### Features

* Auto threads module (beta) opens a thread for each new post in chosen channels ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* clearer dashboard pages: aligned layouts, compact number fields with units, coloured status badges, readable mobile layouts and calmer delete buttons ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* cyan brand colour in the dashboard and on the public pages ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* Events module (beta) with sign-ups, capacity, reminders, a participant role and optional public event pages; events in private channels get a sign-in page instead ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* Fluxer servers can set their own command prefix in Core → Settings; mentions always work ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* insert buttons for placeholders under every message template, with a warning for placeholders a module doesn't know ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* one dashboard: the classic dashboard is removed; every page now lives in the new dashboard, and old links redirect to their new place ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* one date and time format across the dashboard, and setup notes in plain words instead of environment variables ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* push notifications for the Sylo app can go through Postal Pigeon (opt-in with PIGEON_URL); Sylo's own relay stays the default ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* Quote board module (beta): save messages with the message menu or /quote, with an optional public page that never shows quotes from private channels ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* strict content security policy and HSTS on every page, with CSP_REPORT_ONLY=1 as a fallback for self-hosters ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* Suggestions module (beta) with voting, staff decisions with a reason, a log channel and an anonymous mode ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* Temporary roles module (beta): give a role for a set time and Sylo removes it, also after a restart ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* the session secret is generated once and kept in the data folder, so sign-ins and verify/appeal links survive restarts ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* turn a module on or off from its own settings page ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* YouTube alerts arrive within seconds through WebSub when Sylo has a public https address; polling stays as the fallback ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))


### Bug Fixes

* App Store Connect no longer logs an error on every check when TestFlight feedback isn't available ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* auto-moderation immunity roles are saved together with the rest of the settings ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* embed and message editors show all lines of saved text, and embed titles are bold in the preview ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* existing reminders keep their pings after the upgrade ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* hardening of reminders, public pages, data deletion, error reports and outgoing requests ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* malformed or oversized requests no longer raise error alerts ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* on Fluxer, !suggest takes plain text, e.g. !suggest Add a pixel-art channel ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* quotes from private channels stay out of other channels, and the quote board follows thread privacy ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* the public leaderboard shows progress to the next level clearly; the appeal form and its error pages are easier to follow ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* the verify page names the server, follows your theme and enables Verify only once the check has passed ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))
* unknown addresses show a Sylo "Page not found" page instead of a bare error ([ad20325](https://github.com/Ferdinand99/Sylo/commit/ad2032511546bac520a9368c18d20fb8d62f9289))

## [4.10.0](https://github.com/Ferdinand99/Sylo/compare/v4.9.1...v4.10.0) (2026-10-28)


### Features

* the new dashboard is the default (classic retires in 5.0) ([#289](https://github.com/Ferdinand99/Sylo/issues/289)) ([e071f90](https://github.com/Ferdinand99/Sylo/commit/e071f90730e38ab9d9c11cd6e90a98ed2a5d015f))

## [4.9.1](https://github.com/Ferdinand99/Sylo/compare/v4.9.0...v4.9.1) (2026-10-28)


### Bug Fixes

* stop bot error noise from missing guilds, stale interactions and Apple timeouts ([#287](https://github.com/Ferdinand99/Sylo/issues/287)) ([463eb1c](https://github.com/Ferdinand99/Sylo/commit/463eb1c347b6a84491274a8bde5f6fa298e02770))

## [4.9.0](https://github.com/Ferdinand99/Sylo/compare/v4.8.1...v4.9.0) (2026-10-24)


### Features

* **dashboard:** optional error reports and visit counts ([#281](https://github.com/Ferdinand99/Sylo/issues/281)) ([253f1ea](https://github.com/Ferdinand99/Sylo/commit/253f1ea74c3533761756394e326d32559bb6faae))
* optional error reports from the bot ([#283](https://github.com/Ferdinand99/Sylo/issues/283)) ([1889a5e](https://github.com/Ferdinand99/Sylo/commit/1889a5e5751881b7aa179ef955c0a325cfe5e551))

## [4.8.1](https://github.com/Ferdinand99/Sylo/compare/v4.8.0...v4.8.1) (2026-10-22)


### Bug Fixes

* **brand:** use the full-size tile for the favicon and the Windows icon ([c8a4b5a](https://github.com/Ferdinand99/Sylo/commit/c8a4b5a470dc4d8339fd84fd7018d2a246b789b7))

## [4.8.0](https://github.com/Ferdinand99/Sylo/compare/v4.7.2...v4.8.0) (2026-10-22)


### Features

* **brand:** replace the robot logo with the Sylo starling ([#277](https://github.com/Ferdinand99/Sylo/issues/277)) ([5cb65d9](https://github.com/Ferdinand99/Sylo/commit/5cb65d9f366c0a941d86e28bddb86047cb031778))

## [4.7.2](https://github.com/Ferdinand99/Sylo/compare/v4.7.1...v4.7.2) (2026-10-22)


### Bug Fixes

* **dashboard:** show every bot and the per-platform server split on V2 Health ([#273](https://github.com/Ferdinand99/Sylo/issues/273)) ([a2b192b](https://github.com/Ferdinand99/Sylo/commit/a2b192b5ca8126ac31e232355832d5e847a5b0f6))

## [4.7.1](https://github.com/Ferdinand99/Sylo/compare/v4.7.0...v4.7.1) (2026-10-20)


### Bug Fixes

* report recent errors on /health and treat Apple server errors as a warning ([#271](https://github.com/Ferdinand99/Sylo/issues/271)) ([4f04061](https://github.com/Ferdinand99/Sylo/commit/4f04061cff8609f3c5cedece44d9ff8a1d4879db))

## [4.7.0](https://github.com/Ferdinand99/Sylo/compare/v4.6.0...v4.7.0) (2026-10-19)


### Features

* show the changelog in the Sylo app and give the app Sylo violet across app, dashboard and site ([#269](https://github.com/Ferdinand99/Sylo/issues/269)) ([5af9415](https://github.com/Ferdinand99/Sylo/commit/5af94156f57ada50199ba23dc2ccccc974e9c3d0))

## [4.6.0](https://github.com/Ferdinand99/Sylo/compare/v4.5.0...v4.6.0) (2026-10-19)


### Features

* give V2 the look and feel of sylobot.com, add an account menu and a What's new page, and close role-grant gaps ([#266](https://github.com/Ferdinand99/Sylo/issues/266)) ([e0964fc](https://github.com/Ferdinand99/Sylo/commit/e0964fc0a99d4758782d6ebd7f7909200e530e73))

## [4.5.0](https://github.com/Ferdinand99/Sylo/compare/v4.4.0...v4.5.0) (2026-10-18)


### Features

* bring the V2 dashboard level with the classic one, and delete the account from the app ([#261](https://github.com/Ferdinand99/Sylo/issues/261)) ([d8fdf6c](https://github.com/Ferdinand99/Sylo/commit/d8fdf6c9de19a9af8e7bb09ab38c60e22f72f4bd))

## [4.4.0](https://github.com/Ferdinand99/Sylo/compare/v4.3.1...v4.4.0) (2026-10-18)


### Features

* Health page and dev-log notifications for operators in the Sylo app ([#258](https://github.com/Ferdinand99/Sylo/issues/258)) ([389fa32](https://github.com/Ferdinand99/Sylo/commit/389fa32cace6a500ccc07c29002d3869e10eefca))

## [4.3.1](https://github.com/Ferdinand99/Sylo/compare/v4.3.0...v4.3.1) (2026-10-18)


### Bug Fixes

* keep the dashboard signed in instead of re-running the login every 10 minutes ([#256](https://github.com/Ferdinand99/Sylo/issues/256)) ([fcd8a14](https://github.com/Ferdinand99/Sylo/commit/fcd8a149e61993e5e66ff1ccef005dd0bc88f26d))

## [4.3.0](https://github.com/Ferdinand99/Sylo/compare/v4.2.0...v4.3.0) (2026-10-17)


### Features

* security review fixes, account deletion and encrypted off-site backups ([#254](https://github.com/Ferdinand99/Sylo/issues/254)) ([2939451](https://github.com/Ferdinand99/Sylo/commit/2939451cab3f83f63cdb54d63a4ad72a53ce50e6))

## [4.2.0](https://github.com/Ferdinand99/Sylo/compare/v4.1.0...v4.2.0) (2026-10-17)


### Features

* add the Sylo iOS app API, ticket push notifications and the notification relay ([#251](https://github.com/Ferdinand99/Sylo/issues/251)) ([dae07bc](https://github.com/Ferdinand99/Sylo/commit/dae07bc7bd439d259b327a893290b3cec730b799))

## [4.1.0](https://github.com/Ferdinand99/Sylo/compare/v4.0.0...v4.1.0) (2026-10-17)


### Features

* **apple:** add an App Store Connect API client and its settings ([68d4f73](https://github.com/Ferdinand99/Sylo/commit/68d4f73353b9ea39c37f9cfa5a1ac53ec4137d3e))
* **apple:** add an owner-only App Store Connect alerts module ([#247](https://github.com/Ferdinand99/Sylo/issues/247)) ([2c379af](https://github.com/Ferdinand99/Sylo/commit/2c379af1374eb980374b8516c9355d01c50d22d0))

## [4.0.0](https://github.com/Ferdinand99/Sylo/compare/v3.41.1...v4.0.0) (2026-10-12)


### ⚠ BREAKING CHANGES

* run Sylo on Fluxer as well as Discord, with linked dashboard accounts ([#243](https://github.com/Ferdinand99/Sylo/issues/243))

### Features

* run Sylo on Fluxer as well as Discord, with linked dashboard accounts ([#243](https://github.com/Ferdinand99/Sylo/issues/243)) ([548fe38](https://github.com/Ferdinand99/Sylo/commit/548fe38653e0356bc2f287ffa2d7033bd24d637b))

## [3.41.1](https://github.com/Ferdinand99/Sylo/compare/v3.41.0...v3.41.1) (2026-10-11)


### Bug Fixes

* retry-safety for temp-ban/YouTube alerts, reaction-role data los… ([#241](https://github.com/Ferdinand99/Sylo/issues/241)) ([0de95e0](https://github.com/Ferdinand99/Sylo/commit/0de95e06fd0cd5bfe27b0f36716492f33aaa17e9))

## [3.41.0](https://github.com/Ferdinand99/Sylo/compare/v3.40.0...v3.41.0) (2026-10-11)


### Features

* **dashboard:** add a bot-wide audit log for owner-only settings ([#239](https://github.com/Ferdinand99/Sylo/issues/239)) ([9075445](https://github.com/Ferdinand99/Sylo/commit/90754455d9aef9827b307864743c84feccf585ac))

## [3.40.0](https://github.com/Ferdinand99/Sylo/compare/v3.39.0...v3.40.0) (2026-10-11)


### Features

* **dashboard:** add an owner-only announcement banner ([c37ee33](https://github.com/Ferdinand99/Sylo/commit/c37ee334829dbff4699f0502ef42db6695d28721))


### Bug Fixes

* **web:** restrict Bot Personalizer to the bot owner ([#237](https://github.com/Ferdinand99/Sylo/issues/237)) ([d5129ba](https://github.com/Ferdinand99/Sylo/commit/d5129ba9ebda51df07139ff9f9d15f410f449df3))

## [3.39.0](https://github.com/Ferdinand99/Sylo/compare/v3.38.0...v3.39.0) (2026-10-08)


### Features

* **dashboard:** add bulk enable/disable to the V2 overview page ([#233](https://github.com/Ferdinand99/Sylo/issues/233)) ([5532a3b](https://github.com/Ferdinand99/Sylo/commit/5532a3be36e7e7f7b461366af3cf8330a3a4044d))

## [3.38.0](https://github.com/Ferdinand99/Sylo/compare/v3.37.0...v3.38.0) (2026-09-26)


### Features

* **sticky:** support embeds, not just plain text ([e027ed6](https://github.com/Ferdinand99/Sylo/commit/e027ed64f43264b2fa9b9a76e275596d397facbb))

## [3.37.0](https://github.com/Ferdinand99/Sylo/compare/v3.36.0...v3.37.0) (2026-09-25)


### Features

* **dashboard:** add YouTube alerts V2 config page ([#222](https://github.com/Ferdinand99/Sylo/issues/222)) ([d860a2e](https://github.com/Ferdinand99/Sylo/commit/d860a2ee5adf1acc0d36270534de9121bc094426))

## [3.36.0](https://github.com/Ferdinand99/Sylo/compare/v3.35.0...v3.36.0) (2026-09-24)


### Features

* **tickets:** option to include the opening message in the staff alert; fix a Postgres timestamp crash on close ([066051a](https://github.com/Ferdinand99/Sylo/commit/066051aa8c36293f4148e462515d0b1ddefd9533))


### Bug Fixes

* **honeypot:** permission gap silently broke the live catch counter; feat(web-v2): add Roadmap to the V2 dashboard ([#220](https://github.com/Ferdinand99/Sylo/issues/220)) ([804215e](https://github.com/Ferdinand99/Sylo/commit/804215eb759f7139df3aeb75361388a909164f5f))
* **honeypot:** permission gap silently broke the live catch counter; feat(web-v2): add Roadmap to the V2 dashboard ([#221](https://github.com/Ferdinand99/Sylo/issues/221)) ([824fe1d](https://github.com/Ferdinand99/Sylo/commit/824fe1d620d433b5d7ea51a7e4537fd21fb6886e))
* Roadmap routing fixed ([952b7d4](https://github.com/Ferdinand99/Sylo/commit/952b7d46804133d51f6b87203a11ec3a466af216))

## [3.35.0](https://github.com/Ferdinand99/Sylo/compare/v3.34.0...v3.35.0) (2026-09-23)


### Features

* **web:** add a self-hosted roadmap + voting board, replacing Fider ([#216](https://github.com/Ferdinand99/Sylo/issues/216)) ([cdee5c3](https://github.com/Ferdinand99/Sylo/commit/cdee5c3d6130ac7aac4d3b0a21bc556529ffcc24))
* **web:** render roadmap descriptions as markdown, fix suggest-form layout ([347345d](https://github.com/Ferdinand99/Sylo/commit/347345de6292ae5d0e9308d7385c3ae136fd4b41))

## [3.34.0](https://github.com/Ferdinand99/Sylo/compare/v3.33.0...v3.34.0) (2026-09-23)


### Features

* **moderation:** add Honeypot trap channels/messages ([#211](https://github.com/Ferdinand99/Sylo/issues/211)) ([8530f35](https://github.com/Ferdinand99/Sylo/commit/8530f3510b462e7e0f0cfe77abb1d414342e9d1c))
* **moderation:** add Honeypot trap channels/messages ([#211](https://github.com/Ferdinand99/Sylo/issues/211)) ([#214](https://github.com/Ferdinand99/Sylo/issues/214)) ([8530f35](https://github.com/Ferdinand99/Sylo/commit/8530f3510b462e7e0f0cfe77abb1d414342e9d1c))

## [3.33.0](https://github.com/Ferdinand99/Sylo/compare/v3.32.1...v3.33.0) (2026-09-22)


### Features

* **dashboard:** add Sticky messages V2 config page ([#209](https://github.com/Ferdinand99/Sylo/issues/209)) ([f1d9702](https://github.com/Ferdinand99/Sylo/commit/f1d970201ef0f89ff8c085df67d070c962e7dffd))

## [3.32.1](https://github.com/Ferdinand99/Sylo/compare/v3.32.0...v3.32.1) (2026-09-19)


### Bug Fixes

* **bot:** paginate /help by category to stay under Discord's field limit ([2c28de3](https://github.com/Ferdinand99/Sylo/commit/2c28de32f320cc424aa6b410c2298ac0d91cd815))

## [3.32.0](https://github.com/Ferdinand99/Sylo/compare/v3.31.0...v3.32.0) (2026-09-19)


### Features

* **dashboard:** add opt-in V2 dashboard foundation (React + Vite) ([#201](https://github.com/Ferdinand99/Sylo/issues/201)) ([a5057ab](https://github.com/Ferdinand99/Sylo/commit/a5057ab74e80495cc65db4d5ea1fd57a84b1b5cf))

## [3.31.0](https://github.com/Ferdinand99/Sylo/compare/v3.30.3...v3.31.0) (2026-09-19)


### Features

* **modules:** add Auto-react module ([#203](https://github.com/Ferdinand99/Sylo/issues/203)) ([7f73f89](https://github.com/Ferdinand99/Sylo/commit/7f73f89e71b05535a53c92b39f331feac67a97f2))

## [3.30.3](https://github.com/Ferdinand99/Sylo/compare/v3.30.2...v3.30.3) (2026-09-16)


### Bug Fixes

* **welcome:** stop the autorole toggle from reverting after save ([#199](https://github.com/Ferdinand99/Sylo/issues/199)) ([38fa4f9](https://github.com/Ferdinand99/Sylo/commit/38fa4f99c5d58b20518dc6f178e88ff1a6750522))

## [3.30.2](https://github.com/Ferdinand99/Sylo/compare/v3.30.1...v3.30.2) (2026-09-16)


### Bug Fixes

* **github:** only post changelog entries from the repo's default branch ([fb83da7](https://github.com/Ferdinand99/Sylo/commit/fb83da7ee6a5222ff1abcf191f83f61fd35d540b))

## [3.30.1](https://github.com/Ferdinand99/Sylo/compare/v3.30.0...v3.30.1) (2026-09-16)


### Bug Fixes

* **github:** allow saving a watch with only a changelog path, no events checked ([#193](https://github.com/Ferdinand99/Sylo/issues/193)) ([f0c56f1](https://github.com/Ferdinand99/Sylo/commit/f0c56f16e5aed47fe236bc4c7e0e0ee9b1cf1315))

## [3.30.0](https://github.com/Ferdinand99/Sylo/compare/v3.29.1...v3.30.0) (2026-09-16)


### Features

* **github:** add GitHub alerts — post repo activity, ping roles, extract changelog entries ([#191](https://github.com/Ferdinand99/Sylo/issues/191)) ([466ba0f](https://github.com/Ferdinand99/Sylo/commit/466ba0fc56418a7bd1bea7e65072f2cb5a4e46e9))

## [3.29.1](https://github.com/Ferdinand99/Sylo/compare/v3.29.0...v3.29.1) (2026-09-10)


### Bug Fixes

* note role-ping format in the embed builder ([#188](https://github.com/Ferdinand99/Sylo/issues/188)) ([f64f1dd](https://github.com/Ferdinand99/Sylo/commit/f64f1dd1d5e1b8e712bff53cf88690b96a96f01d))

## [3.29.0](https://github.com/Ferdinand99/Sylo/compare/v3.28.0...v3.29.0) (2026-09-10)


### Features

* **counting:** temporarily remove a role when someone breaks the streak ([#185](https://github.com/Ferdinand99/Sylo/issues/185)) ([020f8b1](https://github.com/Ferdinand99/Sylo/commit/020f8b16cd2ffc76ceb37a498d0be1d90396aa9b))

## [3.28.0](https://github.com/Ferdinand99/Sylo/compare/v3.27.1...v3.28.0) (2026-09-09)


### Features

* **observability:** add a dedicated dev-log channel for proactive error alerts ([#182](https://github.com/Ferdinand99/Sylo/issues/182)) ([316a097](https://github.com/Ferdinand99/Sylo/commit/316a0972f31af896b093090668247633ef368c56))

## [3.27.1](https://github.com/Ferdinand99/Sylo/compare/v3.27.0...v3.27.1) (2026-09-08)


### Bug Fixes

* **youtube-alerts:** raise the HTML scan cap truncating channel/live scrapes ([#179](https://github.com/Ferdinand99/Sylo/issues/179)) ([cc96850](https://github.com/Ferdinand99/Sylo/commit/cc968506c0a6187b8d42a7547cca61bdb18e8196))

## [3.27.0](https://github.com/Ferdinand99/Sylo/compare/v3.26.0...v3.27.0) (2026-09-07)


### Features

* add a one-time SQLite to Postgres data migration tool ([#174](https://github.com/Ferdinand99/Sylo/issues/174)) ([c9c2391](https://github.com/Ferdinand99/Sylo/commit/c9c23910a842bd02188bcffe4d0722053cfb2ed7))
* add a Postgres-only schema migration runner ([#172](https://github.com/Ferdinand99/Sylo/issues/172)) ([128ca46](https://github.com/Ferdinand99/Sylo/commit/128ca46b3e0c769ece8abcfbc5a93950705101a3))
* convert config export and dashboard stats to the Postgres-optional driver ([#168](https://github.com/Ferdinand99/Sylo/issues/168)) ([adf4201](https://github.com/Ferdinand99/Sylo/commit/adf42013abcf8f0746264bb02f70472aa2f4dd31))
* convert core modules table to the Postgres-optional driver (#N) ([#167](https://github.com/Ferdinand99/Sylo/issues/167)) ([517bb3c](https://github.com/Ferdinand99/Sylo/commit/517bb3c9cd6e483d154be741d8044ff48fd8381b))
* convert guild purge and data retention to the Postgres-optional… ([#169](https://github.com/Ferdinand99/Sylo/issues/169)) ([89d27e7](https://github.com/Ferdinand99/Sylo/commit/89d27e7f0618969e222a9eecace9d74bfecc45eb))
* convert modCases and leveling modules to the Postgres-optional driver (#N) ([#165](https://github.com/Ferdinand99/Sylo/issues/165)) ([685bb74](https://github.com/Ferdinand99/Sylo/commit/685bb74c807eaf9c8aee788b50030bac388649ed))
* convert temp voice and server insights to the Postgres-optional driver ([#170](https://github.com/Ferdinand99/Sylo/issues/170)) ([84d9383](https://github.com/Ferdinand99/Sylo/commit/84d9383c73b86a2bf3dfa5744e2eab25b43ca312))
* redesign backup/restore for Postgres via pg_dump/pg_restore ([#173](https://github.com/Ferdinand99/Sylo/issues/173)) ([5ee144b](https://github.com/Ferdinand99/Sylo/commit/5ee144b7d4f379c1496c4fbf43f1bf7854b3e282))

## [3.26.0](https://github.com/Ferdinand99/Sylo/compare/v3.25.0...v3.26.0) (2026-09-07)


### Features

* convert afk module to the Postgres driver shim ([#145](https://github.com/Ferdinand99/Sylo/issues/145)) ([6d427cf](https://github.com/Ferdinand99/Sylo/commit/6d427cfbd4d99bbec0f99a3db3525f48274d6536))
* convert appSettings module to the Postgres driver shim ([#149](https://github.com/Ferdinand99/Sylo/issues/149)) ([83c7425](https://github.com/Ferdinand99/Sylo/commit/83c7425503d7e1ad8c81f46a0923127be9bc7a1e))
* convert ban appeals to the Postgres-optional driver (#N) ([#160](https://github.com/Ferdinand99/Sylo/issues/160)) ([75fc6ec](https://github.com/Ferdinand99/Sylo/commit/75fc6ec3780097bbc9c9d05e9878cfd4f594c3b7))
* convert birthdays module to the Postgres driver shim ([#148](https://github.com/Ferdinand99/Sylo/issues/148)) ([3966edb](https://github.com/Ferdinand99/Sylo/commit/3966edbb3b7038d1ff8671619c07ce1c766263a7))
* convert channel-locks and starboard modules to the Postgres driver shim ([#152](https://github.com/Ferdinand99/Sylo/issues/152)) ([0dca125](https://github.com/Ferdinand99/Sylo/commit/0dca125162acac9dc17e4c896041ba240debf79a))
* convert command-overrides and cache modules to the Postgres driver shim ([#157](https://github.com/Ferdinand99/Sylo/issues/157)) ([3ab9293](https://github.com/Ferdinand99/Sylo/commit/3ab92934d2d2646abb1002952fa8900f416ce081))
* convert counting module to the Postgres driver shim ([#154](https://github.com/Ferdinand99/Sylo/issues/154)) ([1c3098b](https://github.com/Ferdinand99/Sylo/commit/1c3098bcb5f3b85f374c450acefbdd73303a6246))
* convert guild-settings module to the Postgres driver shim ([#156](https://github.com/Ferdinand99/Sylo/issues/156)) ([a5c38ab](https://github.com/Ferdinand99/Sylo/commit/a5c38abe299380995745618cebe579c87fd4170c))
* convert invite tracker to the Postgres-optional driver (#N) ([#158](https://github.com/Ferdinand99/Sylo/issues/158)) ([d4db9a2](https://github.com/Ferdinand99/Sylo/commit/d4db9a25e1fc030c30a7437e3ac5daed2d673fba))
* convert leaderboard-vanity module to the Postgres driver shim ([#150](https://github.com/Ferdinand99/Sylo/issues/150)) ([67f8e04](https://github.com/Ferdinand99/Sylo/commit/67f8e047949a0e606f5fd7ad968baf045211e5ef))
* convert polls and composed-messages modules to the Postgres driver shim ([#155](https://github.com/Ferdinand99/Sylo/issues/155)) ([41150fa](https://github.com/Ferdinand99/Sylo/commit/41150fa1cadc44e28e8d1c01d5d75e5456837cf9))
* convert posted-keys module to the Postgres driver shim ([#153](https://github.com/Ferdinand99/Sylo/issues/153)) ([454f2d6](https://github.com/Ferdinand99/Sylo/commit/454f2d689ce20e86af9e5b594059ffc626e8150e))
* convert reminders and audit log to the Postgres-optional driver (#N) ([#159](https://github.com/Ferdinand99/Sylo/issues/159)) ([5d52c0c](https://github.com/Ferdinand99/Sylo/commit/5d52c0cfc8c8899ae81e145a8a59804cf3babf48))
* convert temp-bans module to the Postgres driver shim ([#151](https://github.com/Ferdinand99/Sylo/issues/151)) ([e34d018](https://github.com/Ferdinand99/Sylo/commit/e34d018bf35922798d1edd35ecb8687ac0e53509))
* convert tickets module to the Postgres-optional driver (#N) ([#161](https://github.com/Ferdinand99/Sylo/issues/161)) ([261cdc9](https://github.com/Ferdinand99/Sylo/commit/261cdc94f1049ed9d11a51e8bfa435f24bff1213))


### Bug Fixes

* cap the OAuth session cookie to guild ids only, not the full guild list ([#164](https://github.com/Ferdinand99/Sylo/issues/164)) ([379dd35](https://github.com/Ferdinand99/Sylo/commit/379dd350718d956f561a61119de304edd7b67010))
* remove timing race in channel-cleanup test ([#147](https://github.com/Ferdinand99/Sylo/issues/147)) ([8eddad3](https://github.com/Ferdinand99/Sylo/commit/8eddad336d08344d01ab48e287da968cd3226a58))

## [3.25.0](https://github.com/Ferdinand99/Sylo/compare/v3.24.0...v3.25.0) (2026-09-06)


### Features

* build the Postgres driver shim, convert channel-cleanup ([#143](https://github.com/Ferdinand99/Sylo/issues/143)) ([7a4e4ea](https://github.com/Ferdinand99/Sylo/commit/7a4e4ea70666388cc68277e26f882326cf83f19e))

## [3.24.0](https://github.com/Ferdinand99/Sylo/compare/v3.23.0...v3.24.0) (2026-09-06)


### Features

* add opt-in Postgres config + CI scaffolding ([bc0f34d](https://github.com/Ferdinand99/Sylo/commit/bc0f34d523f1b262272e2c01a1bf06fa8f85b90c))

## [3.23.0](https://github.com/Ferdinand99/Sylo/compare/v3.22.4...v3.23.0) (2026-09-05)


### Features

* add scheduled channel cleanup module ([#139](https://github.com/Ferdinand99/Sylo/issues/139)) ([34dc712](https://github.com/Ferdinand99/Sylo/commit/34dc71235ea0babe5e3c6414d7c7a91ed3484ca3))

## [3.22.4](https://github.com/Ferdinand99/Sylo/compare/v3.22.3...v3.22.4) (2026-09-05)


### Bug Fixes

* reject open-redirect returnTo paths and rate-limit requireAuth ([#136](https://github.com/Ferdinand99/Sylo/issues/136)) ([7ca6b3b](https://github.com/Ferdinand99/Sylo/commit/7ca6b3b97c7e18977451784805d95a26b3b3127f))

## [3.22.3](https://github.com/Ferdinand99/Sylo/compare/v3.22.2...v3.22.3) (2026-09-04)


### Bug Fixes

* don't let htmx-boosted navigations hit Discord's OAuth redirect … ([88207a0](https://github.com/Ferdinand99/Sylo/commit/88207a0e90c48c7f02ed3dfb9a0241a749871fe8))
* don't let htmx-boosted navigations hit Discord's OAuth redirect directly ([1131078](https://github.com/Ferdinand99/Sylo/commit/1131078576b4cfd25b0579aa5a0b1ed13953f5c3))
* rate-limit the new session-refresh check + a missing backup-download limiter ([65b80e6](https://github.com/Ferdinand99/Sylo/commit/65b80e69780fc54681b185373d7d167a4bebcbbe))

## [3.22.2](https://github.com/Ferdinand99/Sylo/compare/v3.22.1...v3.22.2) (2026-09-04)


### Bug Fixes

* refresh a stale guild-list session automatically ([8599034](https://github.com/Ferdinand99/Sylo/commit/859903463443e813a7a8517d4ebf772bf4390b6e))

## [3.22.1](https://github.com/Ferdinand99/Sylo/compare/v3.22.0...v3.22.1) (2026-09-04)


### Bug Fixes

* gate /health to OWNER_IDS instead of any signed-in user ([#126](https://github.com/Ferdinand99/Sylo/issues/126)) ([22ef2f8](https://github.com/Ferdinand99/Sylo/commit/22ef2f84255d080f3ed39fea0c7f60dafe7c625c))

## [3.22.0](https://github.com/Ferdinand99/Sylo/compare/v3.21.0...v3.22.0) (2026-09-04)


### Features

* internal gateway sharding via DISCORD_SHARD_COUNT ([#124](https://github.com/Ferdinand99/Sylo/issues/124)) ([d30e802](https://github.com/Ferdinand99/Sylo/commit/d30e802fe9df19f5ea74667eda88ac9f3ceec605))

## [3.21.0](https://github.com/Ferdinand99/Sylo/compare/v3.20.0...v3.21.0) (2026-09-04)


### Features

* per-server auto-prune for old closed tickets and inactive cases ([951b952](https://github.com/Ferdinand99/Sylo/commit/951b952de9dff0e53f78b2acbb7ee3b053af231a))

## [3.20.0](https://github.com/Ferdinand99/Sylo/compare/v3.19.3...v3.20.0) (2026-09-03)


### Features

* add /mydata self-service data export ([5f7ec3d](https://github.com/Ferdinand99/Sylo/commit/5f7ec3d322b46039f10358481d24fae082a8edd8))

## [3.19.3](https://github.com/Ferdinand99/Sylo/compare/v3.19.2...v3.19.3) (2026-09-03)


### Bug Fixes

* show temp-voice channel names on the Insights top list ([c8885f8](https://github.com/Ferdinand99/Sylo/commit/c8885f8ebbfa2c584d1915c311222da7f3e5bd8a))

## [3.19.2](https://github.com/Ferdinand99/Sylo/compare/v3.19.1...v3.19.2) (2026-09-03)


### Bug Fixes

* build the YouTube resolver request from a literal youtube.com or… ([a4ec2c2](https://github.com/Ferdinand99/Sylo/commit/a4ec2c29ae3db712d86f937b557b71cff4713afe))

## [3.19.1](https://github.com/Ferdinand99/Sylo/compare/v3.19.0...v3.19.1) (2026-09-03)


### Bug Fixes

* harden the feed parser, YouTube resolver and alert URL parsing (CodeQL) ([6240733](https://github.com/Ferdinand99/Sylo/commit/6240733d7d8bd38e5d47c5e53dd915bbae1ca7ac))
* harden the feed parser, YouTube resolver and alert URL parsing (CodeQL) ([#113](https://github.com/Ferdinand99/Sylo/issues/113)) ([6240733](https://github.com/Ferdinand99/Sylo/commit/6240733d7d8bd38e5d47c5e53dd915bbae1ca7ac))

## [3.19.0](https://github.com/Ferdinand99/Sylo/compare/v3.18.0...v3.19.0) (2026-09-03)


### Features

* clean up the "went live" alert message when a stream ends ([#110](https://github.com/Ferdinand99/Sylo/issues/110)) ([#111](https://github.com/Ferdinand99/Sylo/issues/111)) ([94cafe2](https://github.com/Ferdinand99/Sylo/commit/94cafe2add6f047574033dded81f341f8d99152f))

## [3.18.0](https://github.com/Ferdinand99/Sylo/compare/v3.17.0...v3.18.0) (2026-09-03)


### Features

* numbered moderation case log with /history and /case ([#108](https://github.com/Ferdinand99/Sylo/issues/108)) ([cce1358](https://github.com/Ferdinand99/Sylo/commit/cce13587add241f2dda5e713581ab05655272afe))

## [3.17.0](https://github.com/Ferdinand99/Sylo/compare/v3.16.0...v3.17.0) (2026-09-03)


### Features

* off-site database backups, a Grafana dashboard, and a route-test fix ([#106](https://github.com/Ferdinand99/Sylo/issues/106)) ([1d578af](https://github.com/Ferdinand99/Sylo/commit/1d578afe2da015103c75b3b8f6b4dc54000957c6))

## [3.16.0](https://github.com/Ferdinand99/Sylo/compare/v3.15.0...v3.16.0) (2026-09-03)


### Features

* voice XP, XP multipliers, and weekly/monthly leaderboards for leveling ([#104](https://github.com/Ferdinand99/Sylo/issues/104)) ([1097b1d](https://github.com/Ferdinand99/Sylo/commit/1097b1d6bd9dbfc8eb0c16e3adc47539dc437ac7))

## [3.15.0](https://github.com/Ferdinand99/Sylo/compare/v3.14.0...v3.15.0) (2026-09-03)


### Features

* add a RuneScape (OSRS + RS3) stats adapter and flatten /stats ([#101](https://github.com/Ferdinand99/Sylo/issues/101)) ([ff72d39](https://github.com/Ferdinand99/Sylo/commit/ff72d39660621f9e6272babe7dea1ec4fa9a0a93))


### Miscellaneous Chores

* re-anchor release-please to 3.15.0 ([313b67a](https://github.com/Ferdinand99/Sylo/commit/313b67a88b1f952242c776f6958672365d4e1396))

## [3.14.0](https://github.com/Ferdinand99/Sylo/compare/v3.13.0...v3.14.0) (2026-09-03)


### Features

* resolve Reddit, Mastodon and Bluesky handles in the RSS module ([550bbbd](https://github.com/Ferdinand99/Sylo/commit/550bbbd2d7fbc5295c0cff2322e5249264f5ab39))

## [3.13.0](https://github.com/Ferdinand99/Sylo/compare/v3.12.0...v3.13.0) (2026-09-02)


### Features

* insights — voice-channel usage, an hourly view, and on-demand refresh ([9bb052e](https://github.com/Ferdinand99/Sylo/commit/9bb052e5b2505b7349bca8477133e4d90c76af5b))

## [3.12.0](https://github.com/Ferdinand99/Sylo/compare/v3.11.2...v3.12.0) (2026-09-02)


### Features

* use the bot's avatar as the dashboard favicon ([92ba0c9](https://github.com/Ferdinand99/Sylo/commit/92ba0c99e881551b7e1afc4144f4c8dcb868e2c3))
* use the bot's avatar as the dashboard favicon ([fa85eec](https://github.com/Ferdinand99/Sylo/commit/fa85eec81ab6eb01f5a504ddc949030572a66156))

## [3.11.2](https://github.com/Ferdinand99/Sylo/compare/v3.11.1...v3.11.2) (2026-09-02)


### Bug Fixes

* /health rendered JSON instead of the page on an hx-boost sidebar click ([3f18e70](https://github.com/Ferdinand99/Sylo/commit/3f18e707470231d60434833dcb8e90972b14b64f))
* /health rendered JSON instead of the page on an hx-boost sidebar… ([9e66533](https://github.com/Ferdinand99/Sylo/commit/9e6653371be8f75151f784e8de9e56762f4f6133))

## [3.11.1](https://github.com/Ferdinand99/Sylo/compare/v3.11.0...v3.11.1) (2026-09-02)


### Bug Fixes

* sticky messages can bump for other apps' messages, with a per-ch… ([568e937](https://github.com/Ferdinand99/Sylo/commit/568e937c992f56bc3a6cf326e11c075220f8a8f4))
* sticky messages can bump for other apps' messages, with a per-channel cooldown ([1fc1c11](https://github.com/Ferdinand99/Sylo/commit/1fc1c11bbda137529fa58d14d162c6f0b175340c))

## [3.11.0](https://github.com/Ferdinand99/Sylo/compare/v3.10.0...v3.11.0) (2026-09-02)


### Features

* server insights — daily activity charts ([0458032](https://github.com/Ferdinand99/Sylo/commit/04580324c5ba0ebcdcf68726098f37ed9262b5eb))
* server insights — daily activity charts ([e32d387](https://github.com/Ferdinand99/Sylo/commit/e32d38716b5fbe9ad677c536c6456b5a418a1c6e))

## [3.10.0](https://github.com/Ferdinand99/Sylo/compare/v3.9.0...v3.10.0) (2026-09-02)


### Features

* RSS / Atom feed alerts ([834128e](https://github.com/Ferdinand99/Sylo/commit/834128e11be6fc05eb1f466cc78de385af9e6560))
* RSS / Atom feed alerts ([58432c8](https://github.com/Ferdinand99/Sylo/commit/58432c8a7ff25913b095cf43cc1b16e34ac3c3f8))

## [3.9.0](https://github.com/Ferdinand99/Sylo/compare/v3.8.0...v3.9.0) (2026-09-02)


### Features

* Kick.com live alerts ([6557685](https://github.com/Ferdinand99/Sylo/commit/65576854b92cbbdc2637a984a79f027e70f30b1e))
* Kick.com live alerts ([7b13cc7](https://github.com/Ferdinand99/Sylo/commit/7b13cc70caec58886a38e3d79b984feafcac3afb))
* plain-text (no embed) option for Twitch and Kick alerts ([c694b8d](https://github.com/Ferdinand99/Sylo/commit/c694b8d95506500e37ee535b8429900f7f17a494))

## [3.8.0](https://github.com/Ferdinand99/Sylo/compare/v3.7.0...v3.8.0) (2026-09-02)


### Features

* push mappable automod checks to native Discord AutoMod ([ec9b1bb](https://github.com/Ferdinand99/Sylo/commit/ec9b1bb433f5db8d5fb0b91185bc17d023976526))
* push mappable automod checks to native Discord AutoMod ([7674ede](https://github.com/Ferdinand99/Sylo/commit/7674edeca73e9dce3385250e1748feb03d9fcc96))

## [3.7.0](https://github.com/Ferdinand99/Sylo/compare/v3.6.1...v3.7.0) (2026-09-02)


### Features

* Prometheus /metrics endpoint, request logging, and richer /health ([9e418f7](https://github.com/Ferdinand99/Sylo/commit/9e418f77135e45e34d5ae9dee53efefbde17f717))
* Prometheus /metrics endpoint, request logging, and richer /health ([a12ef80](https://github.com/Ferdinand99/Sylo/commit/a12ef80a11c433c1f41bbdc1e42cf393feeda7c4))

## [3.6.1](https://github.com/Ferdinand99/Sylo/compare/v3.6.0...v3.6.1) (2026-09-02)


### Bug Fixes

* temp-voice hub 404 on edit/delete and server-mute in spawned cha… ([38e0c75](https://github.com/Ferdinand99/Sylo/commit/38e0c758a40303bb9b6294ab11d17ef8c8269ea8))
* temp-voice hub 404 on edit/delete and server-mute in spawned channels ([c3af795](https://github.com/Ferdinand99/Sylo/commit/c3af795a26d2e62f6ba38d2bca898b69feca67a5))

## [3.6.0](https://github.com/Ferdinand99/Sylo/compare/v3.5.0...v3.6.0) (2026-09-02)


### Features

* dashboard module filter, light theme, per-module test, bulk toggle ([3b9fbc3](https://github.com/Ferdinand99/Sylo/commit/3b9fbc3feea50d627b6cd17aa182e9cad35506f8))
* dashboard module filter, light theme, per-module test, bulk toggle ([de4d23c](https://github.com/Ferdinand99/Sylo/commit/de4d23cc05e1f6f2c1f28fa2a6654f503166ce63))

## [3.5.0](https://github.com/Ferdinand99/Sylo/compare/v3.4.1...v3.5.0) (2026-09-02)


### Features

* welcome images and a Birthdays module ([c2fb9f8](https://github.com/Ferdinand99/Sylo/commit/c2fb9f8fdf38bf04108941335593d864abb7cfa1))
* welcome images and a Birthdays module ([774d731](https://github.com/Ferdinand99/Sylo/commit/774d731e312a3ef7e4f30974b925e8f536374bba))

## [3.4.1](https://github.com/Ferdinand99/Sylo/compare/v3.4.0...v3.4.1) (2026-09-02)


### Bug Fixes

* hx-boost dashboard nav and show every save as a toast ([79efafc](https://github.com/Ferdinand99/Sylo/commit/79efafcb3745a99c71b3e124daedce36796ca0d8))
* hx-boost dashboard nav and show every save as a toast ([09f0e7c](https://github.com/Ferdinand99/Sylo/commit/09f0e7cfcdc7748365b804a0a58794a61c7a7c54))
* toast reliably after hx-boost nav, no result-banner flash ([26db4d8](https://github.com/Ferdinand99/Sylo/commit/26db4d8a3226967b7ccf0475dad5ffa0a94638d6))

## [3.4.0](https://github.com/Ferdinand99/Sylo/compare/v3.3.0...v3.4.0) (2026-09-02)


### Features

* channel lock/lockdown and temporary bans ([e76a031](https://github.com/Ferdinand99/Sylo/commit/e76a0314b3c486c2e0a8e30cb5b915ce068bc94c))
* channel lock/lockdown and temporary bans ([c77b150](https://github.com/Ferdinand99/Sylo/commit/c77b1504cb31ed5585861064f90405befc674d3f))
* remove and clear warnings from the dashboard ([1e4bed9](https://github.com/Ferdinand99/Sylo/commit/1e4bed989d8728756f0d241e4eeecfc69e9e9af8))
* surface channel locks and temp-bans on the moderation page ([9ff5284](https://github.com/Ferdinand99/Sylo/commit/9ff52840a4f00d6d13718bd995d0575051f3cd2a))


### Bug Fixes

* keep the Infractions tab selected after a moderation action ([ace737f](https://github.com/Ferdinand99/Sylo/commit/ace737f7d0fe2d57874f5f116791e31478163f4f))

## [3.3.0](https://github.com/Ferdinand99/Sylo/compare/v3.2.0...v3.3.0) (2026-09-02)


### Features

* publish multi-arch (amd64 + arm64) Docker images ([b115906](https://github.com/Ferdinand99/Sylo/commit/b115906165c3e40b4961921e158e8dc924924e97))


### Bug Fixes

* harden the dashboard — open-mode CSRF, rate limits, clean shutdown ([603ac91](https://github.com/Ferdinand99/Sylo/commit/603ac9129630c8111cd000b5539d0a53db8e3675))

## [3.2.0](https://github.com/Ferdinand99/Sylo/compare/v3.1.0...v3.2.0) (2026-09-02)


### Features

* Member data page — inspect and erase a member's data with a DM receipt ([2273def](https://github.com/Ferdinand99/Sylo/commit/2273def275de6d8db1337fcb46699aded5bd3553))


### Bug Fixes

* /forget also clears AFK status and giveaway entries ([1aaf451](https://github.com/Ferdinand99/Sylo/commit/1aaf4514471d7b3d6fa03f0b1e5786a5b1ab31f8))

## [3.1.0](https://github.com/Ferdinand99/Sylo/compare/v3.0.0...v3.1.0) (2026-09-01)


### Features

* icon hero on all guild sub-pages; match sidebar icons ([b88403f](https://github.com/Ferdinand99/Sylo/commit/b88403ff21a455c2441e6b1f9feeeb87379a6736))
* module-page hero header and empty-state component ([d177530](https://github.com/Ferdinand99/Sylo/commit/d1775307e27b009e9aec7b40bf319fcb9436a6cc))

## [3.0.0](https://github.com/Ferdinand99/Sylo/compare/v2.14.0...v3.0.0) (2026-09-01)


### ⚠ BREAKING CHANGES

* requires Node 22; DISCORD_GUILD_ID renamed to DISCORD_DEV_GUILD_IDS; /stats now requires the new Game stats module to be enabled; the reminders module id changed from scheduled-messages to reminders.

### Features

* leaderboard vanity URLs; move cached-stats list to the Game stats page ([21b3f07](https://github.com/Ferdinand99/Sylo/commit/21b3f07a8804421e8b829922b2770160ecf8de82))
* Node 22, Game stats module, reminders module id, DISCORD_DEV_GUILD_IDS ([d309908](https://github.com/Ferdinand99/Sylo/commit/d309908e6501452c26fa97d0482d503a8771c4ff))

## [2.14.0](https://github.com/Ferdinand99/Sylo/compare/v2.13.0...v2.14.0) (2026-09-01)


### Features

* add a Giveaways module ([8a6869b](https://github.com/Ferdinand99/Sylo/commit/8a6869ba75481be863a884feb9e6546486b17a6c))


### Bug Fixes

* debounce giveaway entry edits, stop reroll re-pinging, batch leaderboard fetch ([ca0eb2d](https://github.com/Ferdinand99/Sylo/commit/ca0eb2d44cb60f8ed379c492021324878303eade))

## [2.13.0](https://github.com/Ferdinand99/Sylo/compare/v2.12.0...v2.13.0) (2026-09-01)


### Features

* button and dropdown styles for self-assign roles ([af6c642](https://github.com/Ferdinand99/Sylo/commit/af6c6428e7a23ed3842c565b189ee0a996bd923d))
* render /rank and /leaderboard as image cards ([12a687c](https://github.com/Ferdinand99/Sylo/commit/12a687ce259d1f4839cb3937f4a1d65d9d20a786))

## [2.12.0](https://github.com/Ferdinand99/Sylo/compare/v2.11.0...v2.12.0) (2026-09-01)


### Features

* automatic database backups, restore and WAL checkpointing ([d3394c3](https://github.com/Ferdinand99/Sylo/commit/d3394c3297443f8135e2bee155c7d1afafb1f1ac))
* structured logging, /health error history, and CSRF protection ([ee51021](https://github.com/Ferdinand99/Sylo/commit/ee51021f0ae932ad7438ddff13f6f18d8144c9d5))

## [2.11.0](https://github.com/Ferdinand99/Sylo/compare/v2.10.0...v2.11.0) (2026-08-31)


### Features

* add Twitch and YouTube alert modules ([af67f5b](https://github.com/Ferdinand99/Sylo/commit/af67f5be6b18c82fc3b3788da2f532ab2596625a))
* add Twitch and YouTube alert modules ([f8b4035](https://github.com/Ferdinand99/Sylo/commit/f8b4035aa0b8fb04f522b08c4e9680f308c97368))
* add Twitch and YouTube alert modules ([8591faf](https://github.com/Ferdinand99/Sylo/commit/8591faf4c14ef062fdaa21323db0a0614596c8c8))
* rebuild Temporary voice channels as MEE6-style hubs with /voice-* commands ([5d64607](https://github.com/Ferdinand99/Sylo/commit/5d64607b15f59bb880b7108be322d52cccf41791))
* rework Scheduled messages into MEE6-style Reminders ([a93ff51](https://github.com/Ferdinand99/Sylo/commit/a93ff51430c45ff226a019231b2bc1f0cf9b35c9))

## [2.10.0](https://github.com/Ferdinand99/Sylo/compare/v2.9.2...v2.10.0) (2026-08-31)


### Features

* add a Polls module ([aca2672](https://github.com/Ferdinand99/Sylo/commit/aca2672ec784ec03714a9c1c92527e91123f39ed))
* rebuild the Message Creator as MEE6-style Embed Messages ([92d4801](https://github.com/Ferdinand99/Sylo/commit/92d48010cabf04648142c583c102f301ad3c6840))

## [2.9.2](https://github.com/Ferdinand99/Sylo/compare/v2.9.1...v2.9.2) (2026-08-31)


### Bug Fixes

* distinguish missing-permission from untrackable in the invite tracker ([a49413a](https://github.com/Ferdinand99/Sylo/commit/a49413a2705f3443e9a2ae1d34e880cd0b8839cf))

## [2.9.1](https://github.com/Ferdinand99/Sylo/compare/v2.9.0...v2.9.1) (2026-08-31)


### Bug Fixes

* clearer permission feedback in /invites ([5e5e248](https://github.com/Ferdinand99/Sylo/commit/5e5e2482a220ff58bd3f7678946a60c2beeaa9c6))

## [2.9.0](https://github.com/Ferdinand99/Sylo/compare/v2.8.1...v2.9.0) (2026-08-31)


### Features

* rebuild custom commands and add an invite tracker ([e892630](https://github.com/Ferdinand99/Sylo/commit/e892630c8e563d544b38f09d4e51fd83b38ecd4f))

## [2.8.1](https://github.com/Ferdinand99/Sylo/compare/v2.8.0...v2.8.1) (2026-08-30)


### Bug Fixes

* accept multiple DISCORD_GUILD_ID values and handle a missing bot member ([2b461a4](https://github.com/Ferdinand99/Sylo/commit/2b461a4237a2dbefa44ddc103bbe14430990874d))

## [2.8.0](https://github.com/Ferdinand99/Sylo/compare/v2.7.1...v2.8.0) (2026-08-30)


### Features

* add a Starboard module ([abea2b7](https://github.com/Ferdinand99/Sylo/commit/abea2b7164de4f3da0fa9849c0a8566db88ae467))

## [2.7.1](https://github.com/Ferdinand99/Sylo/compare/v2.7.0...v2.7.1) (2026-08-30)


### Bug Fixes

* use a valid CDN size for the sidebar guild icon ([f1c0012](https://github.com/Ferdinand99/Sylo/commit/f1c0012931e6aa6c2722528dfcad8013d67680a9))

## [2.7.0](https://github.com/Ferdinand99/Sylo/compare/v2.6.0...v2.7.0) (2026-08-30)


### Features

* MEE6-style dashboard redesign + temp voice & welcome channel modules ([a832d5f](https://github.com/Ferdinand99/Sylo/commit/a832d5fdc670c963fc4da64ec3469b956a29ba13))

## [2.6.0](https://github.com/Ferdinand99/Sylo/compare/v2.5.1...v2.6.0) (2026-08-30)


### Features

* add temporary voice channels module ([61f0b7d](https://github.com/Ferdinand99/Sylo/commit/61f0b7da32fa04d5cb67fa129a8da7766688639b))

## [2.5.1](https://github.com/Ferdinand99/Sylo/compare/v2.5.0...v2.5.1) (2026-08-30)


### Bug Fixes

* make server statistics refresh interval configurable ([74ce4f9](https://github.com/Ferdinand99/Sylo/commit/74ce4f986df79748beb870a70192140c83972358))

## [2.5.0](https://github.com/Ferdinand99/Sylo/compare/v2.4.0...v2.5.0) (2026-08-30)


### Features

* add ban appeal system ([80ce8a3](https://github.com/Ferdinand99/Sylo/commit/80ce8a37c4ed9202e4052edb836b3ca1dff2704f))

## [2.4.0](https://github.com/Ferdinand99/Sylo/compare/v2.3.0...v2.4.0) (2026-08-30)


### Features

* add IsThereAnyDeal as a Free games source ([c765277](https://github.com/Ferdinand99/Sylo/commit/c7652774be0739fbe3836361151c1ecf85ce9544))

## [2.3.0](https://github.com/Ferdinand99/Sylo/compare/v2.2.1...v2.3.0) (2026-08-30)


### Features

* add AFK and Server statistics modules ([0264182](https://github.com/Ferdinand99/Sylo/commit/0264182cda5ccc7b45efc2b19c9f3869714054d7))

## [2.2.1](https://github.com/Ferdinand99/Sylo/compare/v2.2.0...v2.2.1) (2026-08-30)


### Bug Fixes

* **ci:** push Docker media types so Unraid's update check works ([85f5a62](https://github.com/Ferdinand99/Sylo/commit/85f5a628984a776adeee53c3cae47f53366668af))

## [2.2.0](https://github.com/Ferdinand99/Sylo/compare/v2.1.0...v2.2.0) (2026-08-30)


### Features

* add the Verification module (Verify button + Turnstile captcha) ([3ab4ff2](https://github.com/Ferdinand99/Sylo/commit/3ab4ff2abe84f25acc6732e14c5a98493fb8ee77))

## [2.1.0](https://github.com/Ferdinand99/Sylo/compare/v2.0.1...v2.1.0) (2026-08-30)


### Features

* add Autoresponder, /help, and dashboard-configurable bot presence ([5eb3d7d](https://github.com/Ferdinand99/Sylo/commit/5eb3d7d7dca386ff877d819590aa99139bf5fbcb))

## [2.0.1](https://github.com/Ferdinand99/Sylo/compare/v2.0.0...v2.0.1) (2026-08-30)


### Bug Fixes

* **ci:** give the test job placeholder Discord env vars ([ae3a308](https://github.com/Ferdinand99/Sylo/commit/ae3a3081780237e394f30fcf6ea91bc02861cb85))

## [2.0.0](https://github.com/Ferdinand99/Sylo/compare/v1.15.0...v2.0.0) (2026-08-30)


### Features

* 2.0 hardening — CI test gate, data controls, audit log, rate limiting ([9eaeab1](https://github.com/Ferdinand99/Sylo/commit/9eaeab13bdbecf0b6f2fd33695bb93adc4eb98c0))

## [1.15.0](https://github.com/Ferdinand99/Sylo/compare/v1.14.0...v1.15.0) (2026-08-30)


### Features

* make the Leveling module functional with a public leaderboard ([babde97](https://github.com/Ferdinand99/Sylo/commit/babde9707afd371e173254ad992e781c49aca53d))

## [1.14.0](https://github.com/Ferdinand99/Sylo/compare/v1.13.0...v1.14.0) (2026-08-30)


### Features

* make Custom commands and Scheduled messages functional ([876b4e9](https://github.com/Ferdinand99/Sylo/commit/876b4e928a52fa26ef41edf31bb7aa7c21de84dc))

## [1.13.0](https://github.com/Ferdinand99/Sylo/compare/v1.12.0...v1.13.0) (2026-08-30)


### Features

* add Counting mini-game and make Auto-moderation functional ([ce2c345](https://github.com/Ferdinand99/Sylo/commit/ce2c345c416a3f9cb769aad434cce60d6be4acec))

## [1.12.0](https://github.com/Ferdinand99/Sylo/compare/v1.11.0...v1.12.0) (2026-08-29)


### Features

* **bot:** add /version and /about commands ([be7e177](https://github.com/Ferdinand99/Sylo/commit/be7e17753d1866a563be57b898cd06249700fb6b))

## [1.11.0](https://github.com/Ferdinand99/Sylo/compare/v1.10.0...v1.11.0) (2026-08-29)


### Features

* **web:** add topbar server switcher and rework the dashboard ([1b4f254](https://github.com/Ferdinand99/Sylo/commit/1b4f254e621bda6ad34976c186c8cf20ea10acd4))

## [1.10.0](https://github.com/Ferdinand99/Sylo/compare/v1.9.0...v1.10.0) (2026-08-29)


### Features

* Message Creator — compose and send messages/embeds as the bot ([c0009a2](https://github.com/Ferdinand99/Sylo/commit/c0009a28226d512bb07c1f0ba078454e5bce8e63))

## [1.9.0](https://github.com/Ferdinand99/Sylo/compare/v1.8.0...v1.9.0) (2026-08-29)


### Features

* downloadable ticket transcripts with local-time timestamps ([fe43de2](https://github.com/Ferdinand99/Sylo/commit/fe43de2109eaf03ef9f331082a9f4315217fea3e))
* ticket / modmail system (DM the bot, staff reply from the dashboard) ([2e8f98f](https://github.com/Ferdinand99/Sylo/commit/2e8f98f8afd1ced41f9c604abb1c7fc26ea794ba))

## [1.8.0](https://github.com/Ferdinand99/Sylo/compare/v1.7.0...v1.8.0) (2026-08-29)


### Features

* functional Moderation, Reaction roles/Autoroles, and Sticky messages ([1134f55](https://github.com/Ferdinand99/Sylo/commit/1134f55829c20fd9fa4e8381aff0f8ca62f2d5a8))

## [1.7.0](https://github.com/Ferdinand99/Sylo/compare/v1.6.0...v1.7.0) (2026-08-29)


### Features

* functional Server logging and Welcome & leave modules ([f532494](https://github.com/Ferdinand99/Sylo/commit/f532494aabc153d42b3ed5bbd678b8e187e5969b))

## [1.6.0](https://github.com/Ferdinand99/Sylo/compare/v1.5.0...v1.6.0) (2026-08-29)


### Features

* per-guild control panel with module toggles and command management ([7e465a3](https://github.com/Ferdinand99/Sylo/commit/7e465a38bf578de8f24ed494aa623d82ec68256d))

## [1.5.0](https://github.com/Ferdinand99/Sylo/compare/v1.4.1...v1.5.0) (2026-08-29)


### Features

* optional Discord OAuth2 login for the dashboard ([2cac5fe](https://github.com/Ferdinand99/Sylo/commit/2cac5fe090aa5f7192d546c91952ab91a55713d8))

## [1.4.1](https://github.com/Ferdinand99/Sylo/compare/v1.4.0...v1.4.1) (2026-08-29)


### Bug Fixes

* create the SQLite data dir writable on root-owned volume mounts ([1fbd909](https://github.com/Ferdinand99/Sylo/commit/1fbd909ce1094abd0d1a4f135adf2fdc7db09a62))

## [1.4.0](https://github.com/Ferdinand99/Sylo/compare/v1.3.0...v1.4.0) (2026-08-29)


### Features

* tell the dashboard when a warning wasn't logged, fix banner colour ([9571c2d](https://github.com/Ferdinand99/Sylo/commit/9571c2dc0e9c83dd633ae581ba6f397dc2dd0bc3))

## [1.3.0](https://github.com/Ferdinand99/Sylo/compare/v1.2.0...v1.3.0) (2026-08-29)


### Features

* moderation dashboard — mod-log channel, warnings (view + add), bans ([740ea65](https://github.com/Ferdinand99/Sylo/commit/740ea65f24dc75bbf5b0ac9e82747ebd687135be))

## [1.2.0](https://github.com/Ferdinand99/Sylo/compare/v1.1.0...v1.2.0) (2026-08-28)


### Features

* add moderator commands (kick, ban, timeout, purge, warn, modlog) ([25eabff](https://github.com/Ferdinand99/Sylo/commit/25eabffa1904ff2fc411269075446c77c3365f89))

## [1.1.0](https://github.com/Ferdinand99/Sylo/compare/v1.0.0...v1.1.0) (2026-08-28)


### Features

* scaffold Sylo bot, stats adapter, web dashboard, and Docker setup ([109e1f7](https://github.com/Ferdinand99/Sylo/commit/109e1f799c42bf7b92dddfde24a6819662d9b894))
