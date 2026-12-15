# Changelog

## [0.5.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.4.0...plugin-poll-v0.5.0) (2026-12-15)


### Bug Fixes

* every package declares the Bun it is built and tested on ([8f03f19](https://github.com/liebstoeckel/liebstoeckel-app/commit/8f03f1985d6158b3d8fcd7ec21511363d1fc6b97))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.5.0
    * @liebstoeckel/plugin-ui bumped to 0.5.0

## [0.4.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.3.4...plugin-poll-v0.4.0) (2026-10-22)


### Features

* a clean upgrade path from 0.3 to 0.4 ([422ad7d](https://github.com/liebstoeckel/liebstoeckel-app/commit/422ad7db744d1731f1bb302a748c24395015781f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.4.0
    * @liebstoeckel/plugin-ui bumped to 0.4.0

## [0.3.4](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.3.3...plugin-poll-v0.3.4) (2026-06-22)


### Features

* **build:** caret cross-dep ranges + single-copy guard ((internal ADR)) ([d3a9e28](https://github.com/liebstoeckel/liebstoeckel-app/commit/d3a9e28049b79b7ffed66ecae2ba8fd7be2932ce))


### Bug Fixes

* **oss-release:** clear pre-release review blockers across OSS packages ([fd55fb0](https://github.com/liebstoeckel/liebstoeckel-app/commit/fd55fb00715fdb4a9aaf9fe49f75240932d1fc8f))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.3.4
    * @liebstoeckel/plugin-ui bumped to 0.3.4

## [0.3.3](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.3.2...plugin-poll-v0.3.3) (2026-06-09)


### Miscellaneous Chores

* **plugin-poll:** Synchronize liebstoeckel versions


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.3.3
    * @liebstoeckel/plugin-ui bumped to 0.3.3

## [0.3.2](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.3.1...plugin-poll-v0.3.2) (2026-06-07)


### Miscellaneous Chores

* **plugin-poll:** Synchronize liebstoeckel versions


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.3.2
    * @liebstoeckel/plugin-ui bumped to 0.3.2

## [0.3.1](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.3.0...plugin-poll-v0.3.1) (2026-06-07)


### ⚠ BREAKING CHANGES

* npm scope, CLI binary, env vars and runtime globals renamed.

### Features

* **cli:** scaffold real ^version deck deps; version framework 0.1.0 ((internal ADR)) ([ebf6b82](https://github.com/liebstoeckel/liebstoeckel-app/commit/ebf6b82acda1f8f274cd3dd42b822a1b88968e68))
* **engine,plugins:** consistent control icons + mobile chrome overflow ((internal ADR)) ([05ae897](https://github.com/liebstoeckel/liebstoeckel-app/commit/05ae89720ef05cb11e1ba2fa518f3a8c7080cc90))
* **live:** audience write-scope enforcement for hosted sessions ((internal ADR), phase 1) ([c65e4ea](https://github.com/liebstoeckel/liebstoeckel-app/commit/c65e4ea11ac1780e9542d5fabfb57e6ad36e132a))
* **live:** deck-free plugin-state decoder for persisted results ((internal ADR), phase 7-core) ([2dd664e](https://github.com/liebstoeckel/liebstoeckel-app/commit/2dd664efd54a67539702f20815c7e05b04be11c5))
* **mobile:** tap-to-interact plugin breakout on touch screens ([584174d](https://github.com/liebstoeckel/liebstoeckel-app/commit/584174d26479ef02889664770b62cf0b6554cd79))
* **plugin-poll,plugin-qa:** presenter consoles ([dec07dd](https://github.com/liebstoeckel/liebstoeckel-app/commit/dec07dddaf18bd43b3951e967fc1877962abbd8b))
* **plugin-poll:** presenter.title so sibling poll instances are labelled by question ([ee9aa64](https://github.com/liebstoeckel/liebstoeckel-app/commit/ee9aa642ba05df449d7fde166681e720fbd4fbc8))
* **thumbnails:** render plugin fallbacks in captured thumbnails ([d9f2df9](https://github.com/liebstoeckel/liebstoeckel-app/commit/d9f2df9622700968c81fc20634c3feacfe7f20bb))


### Bug Fixes

* **deps:** keep exact workspace pins for cross-deps (revert caret) ([6526a68](https://github.com/liebstoeckel/liebstoeckel-app/commit/6526a68b799a724bfbe6e9467e79d531c9227cb5))
* **deps:** use caret ranges for workspace cross-deps ([3675d30](https://github.com/liebstoeckel/liebstoeckel-app/commit/3675d30829a97ffcf9a47c4e8d9f9f505d86b4a4))
* **presenter:** render previews live (crisp), raise thumbnail res to native 1280x720 ([29c7a42](https://github.com/liebstoeckel/liebstoeckel-app/commit/29c7a42e75b2cbc77ee4101593d56738f65ab749))
* **thumbnails:** drop "offline / start the server" chrome in captures ([57d987b](https://github.com/liebstoeckel/liebstoeckel-app/commit/57d987b1e50fa38aae3679dc1aba45b85611089c))


### Miscellaneous Chores

* force release 0.3.1 (supersede broken 0.3.0 closure) ([87f1142](https://github.com/liebstoeckel/liebstoeckel-app/commit/87f1142a44d814ab86f2112a2e9c8dcd705fb57c))


### Code Refactoring

* rename present-it → liebstoeckel ([1c1dba6](https://github.com/liebstoeckel/liebstoeckel-app/commit/1c1dba6e34502aff8df6bab2f1183ef40bc83a0b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.3.1
    * @liebstoeckel/plugin-ui bumped to 0.3.1

## [0.3.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.2.0...plugin-poll-v0.3.0) (2026-06-07)


### Bug Fixes

* **deps:** keep exact workspace pins for cross-deps (revert caret) ([6526a68](https://github.com/liebstoeckel/liebstoeckel-app/commit/6526a68b799a724bfbe6e9467e79d531c9227cb5))
* **deps:** use caret ranges for workspace cross-deps ([3675d30](https://github.com/liebstoeckel/liebstoeckel-app/commit/3675d30829a97ffcf9a47c4e8d9f9f505d86b4a4))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.3.0
    * @liebstoeckel/plugin-ui bumped to 0.3.0

## [0.2.0](https://github.com/liebstoeckel/liebstoeckel-app/compare/plugin-poll-v0.1.0...plugin-poll-v0.2.0) (2026-06-02)


### ⚠ BREAKING CHANGES

* npm scope, CLI binary, env vars and runtime globals renamed.

### Features

* **cli:** scaffold real ^version deck deps; version framework 0.1.0 ((internal ADR)) ([ebf6b82](https://github.com/liebstoeckel/liebstoeckel-app/commit/ebf6b82acda1f8f274cd3dd42b822a1b88968e68))
* **engine,plugins:** consistent control icons + mobile chrome overflow ((internal ADR)) ([05ae897](https://github.com/liebstoeckel/liebstoeckel-app/commit/05ae89720ef05cb11e1ba2fa518f3a8c7080cc90))
* **live:** audience write-scope enforcement for hosted sessions ((internal ADR), phase 1) ([c65e4ea](https://github.com/liebstoeckel/liebstoeckel-app/commit/c65e4ea11ac1780e9542d5fabfb57e6ad36e132a))
* **live:** deck-free plugin-state decoder for persisted results ((internal ADR), phase 7-core) ([2dd664e](https://github.com/liebstoeckel/liebstoeckel-app/commit/2dd664efd54a67539702f20815c7e05b04be11c5))
* **mobile:** tap-to-interact plugin breakout on touch screens ([584174d](https://github.com/liebstoeckel/liebstoeckel-app/commit/584174d26479ef02889664770b62cf0b6554cd79))
* **plugin-poll,plugin-qa:** presenter consoles ([dec07dd](https://github.com/liebstoeckel/liebstoeckel-app/commit/dec07dddaf18bd43b3951e967fc1877962abbd8b))
* **plugin-poll:** presenter.title so sibling poll instances are labelled by question ([ee9aa64](https://github.com/liebstoeckel/liebstoeckel-app/commit/ee9aa642ba05df449d7fde166681e720fbd4fbc8))
* **thumbnails:** render plugin fallbacks in captured thumbnails ([d9f2df9](https://github.com/liebstoeckel/liebstoeckel-app/commit/d9f2df9622700968c81fc20634c3feacfe7f20bb))


### Bug Fixes

* **presenter:** render previews live (crisp), raise thumbnail res to native 1280x720 ([29c7a42](https://github.com/liebstoeckel/liebstoeckel-app/commit/29c7a42e75b2cbc77ee4101593d56738f65ab749))
* **thumbnails:** drop "offline / start the server" chrome in captures ([57d987b](https://github.com/liebstoeckel/liebstoeckel-app/commit/57d987b1e50fa38aae3679dc1aba45b85611089c))


### Code Refactoring

* rename present-it → liebstoeckel ([1c1dba6](https://github.com/liebstoeckel/liebstoeckel-app/commit/1c1dba6e34502aff8df6bab2f1183ef40bc83a0b))


### Dependencies

* The following workspace dependencies were updated
  * dependencies
    * @liebstoeckel/plugin-sdk bumped to 0.2.0
    * @liebstoeckel/plugin-ui bumped to 0.2.0
