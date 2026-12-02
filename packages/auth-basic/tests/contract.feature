Feature: A generated password from a platform secret logs in, under a limit, by a contract any strategy can run

  @criterion-7
  Scenario: A developer checks a login strategy against the contract
    Given the contract suite from @rafters/mail-auth-basic/contract
    When a developer runs it on the prebuilt login, and on a login that hashes twice for an unknown user
    Then every clause passes for the first, and at least one clause fails for the second
