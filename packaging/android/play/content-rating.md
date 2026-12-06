# Content rating questionnaire (IARC)

**Play Console → Policy and programs → App content → Content ratings → Start
questionnaire.** Google Play uses the IARC questionnaire; the answers below are
true for Termru. Use the e-mail address of the developer account when it asks
for one.

## Category

Choose **Utility, Productivity, Communication, or Other**. Termru is a
productivity and administration tool (an SSH terminal and SFTP client). It is not
a game, a social or dating app, a news app or a reference or educational app.

## Answers

| Topic | Question (as the form words it) | Answer |
|---|---|---|
| Violence | Does the app contain or allow any depictions of violence, blood or gore? | No |
| Sexuality | Does the app contain nudity, sexual content or sexual references? | No |
| Language | Does the app contain profanity or crude humor? | No |
| Controlled substances | Does the app depict, promote or reference drugs, alcohol or tobacco? | No |
| Gambling | Does the app contain simulated or real-money gambling, or contests? | No |
| Fear | Does the app contain frightening or horror content? | No |
| User interaction | Do users interact with each other, or can they share user-generated content with other users? | **No.** Termru has no chat, feed, profile or sharing between users. Sync moves one person's own hosts and settings between that person's own devices, through a server they run. |
| Location | Does the app share the user's current physical location with other users? | No |
| Personal information | Does the app share users' personal information with third parties? | No (see the [data safety answers](data-safety.md)) |
| Purchases | Does the app let users purchase digital goods or services? | No. The app is free, with no purchases and no ads. |
| Web access | Does the app provide unrestricted access to the internet, a web browser or a search engine? | **No.** Termru is not a web browser or search engine. It opens SSH connections to the hosts the user enters, and opens an `http(s)` link from terminal output in the system browser only when the user taps it. |
| Other | Anything about the app that could be of concern to a particular age group? | No |

The expected result is the lowest rating in every system (for example PEGI 3,
ESRB Everyone, USK 0).

## Related declarations in App content

* **Target audience and content:** target age group **18 and over** only; the
  app does not appeal to children and is not part of the Families program.
* **Ads:** the app contains no ads.
* **App access:** no login is needed to use the app. Add a note for the
  reviewers (see [`play-console-setup.md`](play-console-setup.md)): the app is
  an SSH client and needs an SSH server to show a terminal, so give them a
  disposable test host and account.
* **News apps, COVID-19 apps, Government apps, Financial features, Health apps:**
  none apply.
* **Advertising ID:** No.
* **Data safety:** see [`data-safety.md`](data-safety.md).
