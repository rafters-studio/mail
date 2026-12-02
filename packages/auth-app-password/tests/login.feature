Feature: A person logs their mail app in with an app password

  @criterion-1
  Scenario: A person's mail app logs in with an app password
    Given a person with a mailbox and an app password allowed to read
    When their mail app logs in over IMAP with their address and that password
    Then it is logged in to that person's mailbox

  @criterion-2
  Scenario: A wrong password and an unknown address get the same answer
    Given a person with a mailbox and an app password
    When a client logs in with a wrong password, and with an address no one has
    Then both are answered NO [AUTHENTICATIONFAILED], in the same words, after the same number of reads

  @criterion-3
  Scenario: An app password for reading cannot send
    Given a person whose app password is allowed to read only
    When their mail app logs in to submission with it
    Then the login is refused

  @criterion-4
  Scenario: A revoked app password stops working at once
    Given a person's mail app logged in with an app password
    When the person revokes that password, and the app logs in again
    Then the login is refused

  @criterion-5
  Scenario: Someone guessing is cut off, and a person's own mail app is not
    Given the limiter around the login
    When one address sends 10 wrong logins, and a mail app logs in correctly 50 times, one after another
    Then the 11th wrong login never reaches the check, and all 50 correct logins succeed

  @criterion-6
  Scenario: Auth being down is not a wrong password
    Given a verify call that fails
    When a mail app logs in
    Then the login is rejected as unavailable, and never answered as a wrong password
