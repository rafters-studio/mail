Feature: A generated password from a platform secret logs in, under a limit, by a contract any strategy can run

  @criterion-1
  Scenario: A mail app logs in with a generated password
    Given a login list in a platform secret holding one generated entry, and a mailbox with one message
    When a mail app logs in with that entry's password, selects INBOX and fetches the message
    Then each command is answered OK, and the message arrives

  @criterion-2
  Scenario: A wrong password and an unknown user are refused alike
    Given a login list holding one generated entry
    When one mail app logs in with a wrong password, and another as a user the list does not hold
    Then both are answered NO [AUTHENTICATIONFAILED], and each cost one hash

  @criterion-3
  Scenario: No credential reaches stored state
    Given a mail app that has logged in and read a message
    When every file of the Worker's stored state is read
    Then neither the password nor the entry's hash is in any of them

  @criterion-4
  Scenario: Wrong guesses from one address stop at 10
    Given the limit of 10 attempts per client address in a 5-minute window
    When 50 wrong logins race from one address
    Then exactly 10 reach the password check, and the rest are refused without a hash

  @criterion-5
  Scenario: A mail app that reconnects often is never refused
    Given the same limit
    When a mail app logs in correctly 50 times, one after another, from one address
    Then all 50 are logged in

  @criterion-6
  Scenario: A refused address sees a failed login
    Given an address whose 10 attempts in this window were wrong
    When a mail app at that address logs in with the correct password three times
    Then each is answered NO [AUTHENTICATIONFAILED], and the third is followed by "* BYE too many failed logins"

  @criterion-7
  Scenario: A developer checks a login strategy against the contract
    Given the contract suite from @rafters/mail-auth-basic/contract
    When a developer runs it on the prebuilt login, and on a login that hashes twice for an unknown user
    Then every clause passes for the first, and at least one clause fails for the second
