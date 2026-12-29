Feature: A mail app reads mail over IMAP

  @criterion-1
  Scenario: A mail app works through a whole session, however its bytes arrive
    Given mail's IMAP session, and the client steps of the transcript, headers and vanish goldens
    When a mail app sends each step, once whole and once one byte at a time
    Then every response equals the golden, byte for byte

  @criterion-2
  Scenario: Someone guessing a password is cut off at the third failure
    Given mail's IMAP session, and the client steps of the lockout golden
    When a client sends each step
    Then every response equals the golden, and the third failed login ends the session

  @criterion-3
  Scenario: A mail app that sends malformed commands is told why, and the session carries on
    Given mail's IMAP session, and the client steps of the malformed golden
    When a mail app sends each step
    Then each malformed command is answered with its reason, and the command after it is read and answered

  @criterion-4
  Scenario: A client that floods the session is disconnected
    Given mail's IMAP session, and the client steps of the toobig, longline and idlelong goldens
    When a client sends each step
    Then the session ends, its last response naming why

  @criterion-5
  Scenario: A mail app lists, opens and closes its mailboxes
    Given a mail app logged in to an account
    When it lists mailboxes, asks a mailbox's status, selects one, examines one, and closes them
    Then every response equals the transcript golden, and a mailbox opened read-only refuses changes

  @criterion-6
  Scenario: A mail app is told of another client's changes only where IMAP allows
    Given a mail app with INBOX selected, and another client that sets a flag and expunges a message
    When the app fetches by sequence number, and then sends NOOP
    Then the FETCH reports none of the other client's changes, and the NOOP reports them

  @criterion-7
  Scenario: A mail app reads each message's structure and octets
    Given a mail app with INBOX selected, holding the six writer goldens
    When it fetches each message's envelope, structure, header, parts and partial ranges
    Then every response equals the transcript and headers goldens, byte for byte

  @criterion-8
  Scenario: A mail app sets, adds and removes flags
    Given a mail app with INBOX selected read-write
    When it sets, adds and removes flags on its messages
    Then each message reads back with exactly the flags it was left with

  @criterion-9
  Scenario: A mail app searches its mailbox
    Given a mail app with INBOX selected, its messages carrying different flags
    When it searches by flag, by UID range and by combinations of them
    Then each search answers its matches in ascending order

  @criterion-10
  Scenario: A mail app deletes messages for good
    Given a mail app with INBOX selected, and two messages marked deleted
    When it expunges one by UID and then expunges
    Then each expunge is reported, and the mailbox's status counts the messages that remain

  @criterion-11
  Scenario: A mail app waits for new mail
    Given a mail app with INBOX selected
    When it sends IDLE, the mailbox changes while it idles, and it sends DONE
    Then the change is reported as soon as it happens, and DONE ends the wait
