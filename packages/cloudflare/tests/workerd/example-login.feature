Feature: The IMAP example lets a person in with an app password

  @criterion-1
  Scenario: A person's mail app reads and sends with an app password, and one for reading only cannot send
    Given the IMAP example running, an account its operator made with the script, and another whose password is for reading only
    When mail arrives for the first account, and a mail app logs in to IMAP and to submission with each account's address and the password the operator was given
    Then the first account's app reads the mail, and the message it sends is sent and kept in the account's Sent, while the other is let in to IMAP and refused by submission
