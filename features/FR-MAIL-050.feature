# Generated from legion requirement FR-MAIL-050, revision 2026-11-06T01:12:57.784456+00:00.
# Do not edit: regenerate with scripts/features.mjs.

Feature: A generated password from a platform secret logs in, under a limit, by a contract any strategy can run

  @criterion-FR-MAIL-050-c1
  @local
  Scenario: Basic answers the contract, plain
    Given basicStrategy over a list
    When the contract suite runs in workerd
    Then all of its clauses are ok, and every clause did exactly one hash

  @criterion-FR-MAIL-050-c2
  @local
  Scenario: Basic answers the contract, wrapped
    Given basicStrategy wrapped in limited over the Durable Object limiter, with one limiter address per attempt
    When the contract suite runs in workerd
    Then all of its clauses are ok, and every clause did exactly one hash

  @criterion-FR-MAIL-050-c3
  Scenario: The contract catches a wrong strategy
    Given a login that gives null for everyone, one that gives a mailbox for everyone, one that throws, one that hashes twice for an unknown user and once otherwise, and basic run with a counter that never counts
    When the contract suite runs against each
    Then at least one clause is not ok for each, and a throw shows in detail as threw

  @criterion-FR-MAIL-050-c4
  @local
  Scenario: A generated login works through the real session
    Given a list holding one generated entry and a real IMAP session in workerd
    When a client sends LOGIN with the password, SELECT INBOX and FETCH 1 (RFC822), and another client sends LOGIN with a wrong password
    Then the first client's commands each answer OK and the message arrives, and the other gets NO [AUTHENTICATIONFAILED]

  @criterion-FR-MAIL-050-c5
  @local
  Scenario: No credential reaches stored state
    Given the run of the scenario above
    When every file under the fixture's stored state is read as bytes
    Then neither the password nor the entry's hash appears in any of them

  @criterion-FR-MAIL-050-c7
  Scenario: A list that is wrong is handled
    Given a list that is not JSON, JSON that is not an array, and an array with one malformed row and one valid entry
    When a login runs against each
    Then the first rejects, the second gives null after one hash, and on the third the valid entry logs in and the malformed row gives null after one hash

  @criterion-FR-MAIL-050-c8
  Scenario: The command generates a login that works
    Given mail-auth-basic-entry with a user and a mailbox
    When it runs, twice
    Then it exits 0, the password is 64 lowercase hex characters and appears exactly once across stdout and stderr, the entry passes entrySchema with 100,000 iterations, no file is written in its working directory, that entry and password log in through basicStrategy, and the two runs give different passwords and salts

  @criterion-FR-MAIL-050-c9
  Scenario: The command says how to use it
    Given mail-auth-basic-entry with no arguments, one argument, an empty argument, or three arguments
    When it runs
    Then it exits 2, prints usage: mail-auth-basic-entry <user> <mailbox> on stderr and prints nothing on stdout

  @criterion-FR-MAIL-050-c10
  @local
  Scenario: Wrong guesses stay at the limit under refund
    Given correct and wrong logins at one address through limited over the Durable Object limiter, with each correct login completing and refunding, run two ways on new addresses: three loops of 40 correct and three of 40 wrong together, 5 times, and 30 pairs of one correct then one wrong one after another
    When they run
    Then in the racing run at most 10 wrong logins reach the strategy each time, the number of hashes equals the number of logins that reached it, and refused logins hash nothing; and in the run one after another exactly 10 wrong logins reach the strategy

  @criterion-FR-MAIL-050-c11
  @local
  Scenario: The limit holds a race, and reconnecting is not refused
    Given 50 wrong logins raced at one address, 5 times on new addresses, and 50 correct logins one after another at one address
    When they run
    Then exactly 10 of the wrong logins reach the strategy and 10 hash each time, and all 50 correct logins give the mailbox

  @criterion-FR-MAIL-050-c12
  Scenario: The window ends cleanly
    Given a limiter object whose window ended, and one with 10 takes in one window and no refund
    When refund and then take run on the first, and an 11th take runs on the second
    Then refund resolves and creates nothing, take gives true and starts a new window, and the 11th take gives false and leaves the used count at 10
    And a limiter given a clock sets its window's alarm 300000 ms after that clock's time on its first take

  @criterion-FR-MAIL-050-c13
  @local
  Scenario: A limiter refusal looks like a failed login
    Given an address whose 10 attempts in this window were wrong and a real IMAP session from that address
    When the client sends LOGIN with a correct password three times
    Then each gets NO [AUTHENTICATIONFAILED], and the third is followed by * BYE too many failed logins

  @criterion-FR-MAIL-050-c14
  Scenario: limited does what its limiter says
    Given a limiter whose take or refund rejects, one whose take gives false, and a wrapped strategy that gives null
    When a login runs through limited against each
    Then the login rejects; it gives null without calling the wrapped strategy; and refund is not called

  @criterion-FR-MAIL-050-c16
  Scenario: The package is MIT and stands apart from the service layer
    Given the pull request's head
    When the package's src files, package.json and LICENSE are read
    Then no import statement names @rafters/mail-cloudflare, a path into packages/cloudflare or cloudflare:*, the license field is MIT, files lists LICENSE, @rafters/mail-cloudflare appears only under devDependencies, and LICENSE holds the MIT text with Copyright (c) 2026 Sean Silvius

  @criterion-FR-MAIL-050-c19
  @local
  Scenario: A correct password survives a store outage
    Given limited around a login that throws on 30 attempts in a row from one address
    When the login then stops throwing and the correct password is sent
    Then each of the 30 rejects with what the login threw, never null
    And the correct password gets its mailbox
    And wrong passwords from that address still reach the login at most 10 times

  @criterion-FR-MAIL-050-c20
  @local
  Scenario: An unknown user does the work of a wrong password
    Given five batches of 20 unknown-user and 20 wrong-password logins, shuffled together, through the real strategy in workerd, each run inside countHashes
    When they run
    Then every login gives null, and every one of them did the same work, one hash
    And each batch's timing gap is printed, and gates nothing
