# Bulk SMS

This website sends SMS messages to many people through your own MTC SIM card.
The SIM is in an Android phone. The website gives the messages to the phone, and the phone sends them.

```
Browser  →  this website (your computer or server)  →  SMSGate app on the phone  →  MTC
```

## What you can do

- Send one message to many numbers. Paste the numbers, read a CSV file, or select a contact group.
- Add the name of each person with `{name}`, or `{name|customer}` if some names are not known.
- See the number of recipients, the number of SMS and the approximate end time before you confirm.
- Send now or later. Pause, continue, cancel, or try failed messages again.
- See the status of each message, and download a CSV report.
- Keep an opt-out list. People on this list do not get messages.
- Open a link that fills in the form. The format is the same as Tuma SMS:
  `/messages/send?phone=264811234567&message_body=Hello`. The link does not send a message.

## Start the website

1. Install [Node.js](https://nodejs.org) 22.13 or later. No other packages are necessary.
2. Open a terminal window in this folder. Run `npm start`.
3. Open the setup link that the terminal shows. Make a password.

The website starts in **test mode**. In test mode, it does not send real SMS.
Do not close the terminal window. Messages go out only while the website operates.

## Connect the phone

1. Put the MTC SIM in an Android phone. Make sure that the SIM can send a usual SMS.
2. On the phone, install the SMSGate app from its
   [release page](https://github.com/capcom6/android-sms-gateway/releases). Permit the app to send SMS.
3. In the app, set **Local Server** to on. Then tap the start button.
   The app shows an address, a username and a password.
4. Connect the phone and the computer to the same Wi-Fi.
5. On the website, open **Settings**. Select **Phone on the same Wi-Fi**.
   Write the address (for example `http://192.168.1.50:8080`), the username and the password. Save.
6. Send one test SMS to your own number from the same page.

Connect the phone to a charger. Set the battery setting of the app to “unrestricted”, or Android can stop the app.

If the website is on a server in a different location, use **Cloud Server** in the app and
**Phone in a different location** in Settings. Then your messages and phone numbers go through the sms-gate.app server.

## Speed

Android usually permits 30 SMS in 30 minutes for each app. Thus the website sends 55 SMS each hour,
500 SMS each day, from 08:00 to 20:00. You can change these values in Settings.
A long message counts as more than one SMS.

To send faster, first increase the limit on the phone. Connect the phone to a computer that has `adb`, and run:

```
adb shell settings put global sms_outgoing_check_max_count 200
```

Some phones do not obey this setting. Then increase the speed in Settings in small steps.

**MTC can block a SIM that sends too many messages.** Ask MTC which quantity your SIM plan permits.
For large quantities, ask MTC for a business bulk SMS service.

## Before you send to clients

- Send messages only to people who agreed to get them.
- Write your business name in the message, and tell people how to stop the messages.
- The website does not read replies. If a person replies STOP, add the number to the opt-out list on the Contacts page.

## Configuration

Set these environment variables if the defaults are not applicable:

| Variable | Default | Function |
| --- | --- | --- |
| `PORT` | `3000` | Port of the website |
| `HOST` | `127.0.0.1` | Only this computer can open the website. Use `0.0.0.0` to permit other devices. |
| `DATA_DIR` | `data` | Folder of the database. Make a backup of this folder. |
| `SECURE_COOKIES` | – | Set to `1` if the website uses HTTPS |

If you put the website on the internet, use a reverse proxy with HTTPS that keeps the `Host` header.
The database contains your contacts and the password of the SMSGate app. Keep it private.

## Development

Run `npm test`. The tests use a simulated phone and do not send SMS.
