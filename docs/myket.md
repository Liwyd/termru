# Myket integration

The dedicated Myket APK is `Termru_<version>_arm64-v8a_myket.apk`. It keeps the package (`com.liwyd.termru`) and release signing identity used by the existing listing. It does not carry Termru's GitHub updater or Android package-installer permission; Myket distributes its updates. The standard GitHub APK remains self-updating, and the Google Play AAB remains separate.

Android builds distributed outside Google Play show three actions under Settings > About > Myket. Each action opens the installed Myket app using an Android view intent. The app page, review screen and update screen are opened only when the user selects the corresponding action. Myket handles review eligibility and update availability.

The intent uses the running app's package name. Release builds must retain the package name and signing identity of the existing Myket listing. After uploading a new signed APK, submit it for review in the Myket developer console. The listing and its review actions cannot be verified against the new release until Myket approves it.

## Submit a release

1. Download the signed `Termru_<version>_arm64-v8a_myket.apk` from the corresponding GitHub release. Verify the version and signing certificate against the existing Myket release before uploading it.
2. In the Myket developer console, open the existing Termru application, upload the APK as a new version and submit it for review. Complete any requested review notes or changes, then resubmit if necessary.
3. Wait for approval and publication before testing the public listing and review screen with that release.

## Manual verification

1. On an Android device with Myket 9.8.9 or newer installed, install the matching signed APK and open Settings > About. Verify each action opens its corresponding Myket screen. Return to Termru between actions. The update intent requires Myket 9.8.9 or newer.
2. With Myket absent or disabled, select each action and verify Termru displays the installation guidance and remains usable.
3. On a Google Play build, verify the Myket section is absent and the About page identifies Google Play as the update source.
4. Once the release is approved, verify the public listing and update availability using a previous signed release on a device.

Myket documentation is available for [opening the app page](https://myket.ir/docs/technical/intents/open-app-page/), [rating and reviews](https://myket.ir/docs/technical/intents/rate-and-review/) and [checking for updates](https://myket.ir/docs/technical/intents/in-app-update/).
