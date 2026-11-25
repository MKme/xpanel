# Bundled firmware installer source

The application packages esptool 4.11.0 as a separate installer executable. This directory preserves the exact locally bundled Python source archive and licences used to build it. The portable app integration uses only its ESP32 flasher stub.

- [esptool 4.11.0 source](esptool-4.11.0-source.zip)
- [esptool GPL licence](LICENSE)
- [Matching Espressif flasher-stub source](../esptool-legacy-flasher-stub/esptool-legacy-flasher-stub-v1.11.1-source.zip)
- [pyserial licence](pyserial-LICENSE.txt)

Dependency notices are retained in `licenses/`. The original upstream flasher-stub archive and its source commit/hash are recorded in the neighbouring provenance file. Operators install their CYD through Panels; these sources support inspection and rebuilding of the bundled tool.
